import { effectiveGrowupSkills } from './growup-skills.js'
import { cultTrialGrade } from './cult-archive-trial.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
function ledger(c) {
    const old = c.state.cultAbilityElements
    if (!old) return []
    ensure(
        old.version === 1 &&
            Array.isArray(old.elements) &&
            old.elements.every(
                (e) =>
                    uint(e.element_temp_id) &&
                    uint(e.element_conf_id) &&
                    e.executor_id === String(c.id) &&
                    e.number_layers === 1,
            ),
        'Invalid cultivation ability element ledger',
        ErrorCode.GameConfig,
    )
    return old.elements
}
function publish(c, elements, del_elements) {
    if (!elements.length && !del_elements.length) return
    // Current BuffService.ServerElementSync resolves a PlayerEntity UUID.
    // force_sync would clear other systems' player effects as well.
    const push = c.pushBefore ?? c.push
    push('CSProtoServerElementSync', { elements, del_elements, force_sync: false })
}
export function clearCultAbilityElements(c) {
    const old = ledger(c)
    publish(c, [], old)
    delete c.state.cultAbilityElements
}
export function syncCultAbilityElements(c) {
    const state = c.state,
        run = state.cultTrial,
        preview = state.cultTrialPreparation
    const active = run?.map_id === state.world.map_id ? run : preview
    if (!active) {
        clearCultAbilityElements(c)
        return
    }
    const catalog = c.activityCatalog,
        row = catalog.rows.find((r) => r.id === active.activity_id && r.type === 60),
        source = run?.archive_id ? run.archive : state.activities[active.activity_id]?.growup
    ensure(row && source, 'Cultivation ability source unavailable', ErrorCode.GameConfig)
    if (
        !run &&
        (state.world.map_id !== catalog.growup.config(row.systemId).sceneID || String(source.guid) !== active.run_guid)
    ) {
        clearCultAbilityElements(c)
        return
    }
    const { nodes } = effectiveGrowupSkills(catalog.growup, source, row.systemId)
    const heroes = active.heroes ?? []
    const templates = heroes.map((hero) =>
        c.tables.find('hero_interim', Number((BigInt(hero.guid) >> 32n) & 0xffffffn)),
    )
    const bonus = cultTrialGrade(catalog.growup.config(row.systemId), nodes, templates)
    const applied =
        bonus && heroes.some((hero, i) => templates[i]?.id === bonus.template && hero.hero_grade === bonus.grade)
    const desired = [...new Set(nodes.map((node) => node.buffid).filter((id) => id && !(applied && id === bonus.buff)))]
    ensure(desired.every(uint), 'Invalid cultivation ability effect ID', ErrorCode.GameConfig)
    const old = ledger(c),
        removed = old.filter((e) => !desired.includes(e.element_conf_id)),
        kept = old.filter((e) => desired.includes(e.element_conf_id)),
        added = []
    for (const id of desired) {
        if (kept.some((e) => e.element_conf_id === id)) continue
        const next = (state.nextServerElementTempId ?? 0) + 1
        ensure(uint(next), 'Server element identity exhausted', ErrorCode.GameConfig)
        state.nextServerElementTempId = next
        added.push({
            element_temp_id: next,
            element_conf_id: id,
            attacker_id: '0',
            executor_id: String(c.id),
            source_id: '0',
            creator_id: '0',
            skill_id: 0,
            number_layers: 1,
        })
    }
    publish(c, added, removed)
    if (desired.length) state.cultAbilityElements = { version: 1, elements: [...kept, ...added] }
    else delete state.cultAbilityElements
}
