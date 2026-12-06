import policy from '../configs/cathbelle-release-policy.json' with { type: 'json' }
import { activeFormationManager } from './trial-actors.js'
import { heroBattleConfig } from './battle.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const models = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[cathbelle-release] ' + JSON.stringify({ reason, action: 'preserve-cast-skip-unproven-release' }))
    } catch {}
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    let result = null
    try {
        if (
            policy.version !== 1 ||
            policy.enabled !== true ||
            policy.origin !== 'LOCAL' ||
            policy.source !== 'accepted-local-release-skill-and-index' ||
            policy.heroId !== 112001 ||
            policy.condition !== 16067 ||
            policy.conditionName !== 'CathbelleUseSkill' ||
            policy.skillId !== 11200141 ||
            policy.controlId !== 11200141 ||
            policy.subPlayers !== 4 ||
            !Array.isArray(policy.indices) ||
            policy.indices.length !== 2 ||
            policy.indices[0] !== 2 ||
            policy.indices[1] !== 3 ||
            policy.actors !== 'active-formation-heroes-including-active-trials' ||
            policy.history !== 'new-accepted-starts-only' ||
            tables.find('common_condition', policy.condition)?.name !== policy.conditionName ||
            tables.find('common_condition', policy.condition)?.type !== 0 ||
            tables.find('hero', policy.heroId)?.isUsable !== 1
        )
            throw Error('source policy')
        const logic = arenaSkillLogic(tables, policy.skillId),
            levels = tables.get('skill_level').filter((row) => row.skillId === policy.skillId)
        if (
            logic?.skillLogicType !== 0 ||
            logic.skillTag !== '2' ||
            !levels.length ||
            levels.some((row) => row.subSkillId !== policy.controlId) ||
            tables
                .get('skill_entry')
                .some(
                    (row) =>
                        (row.skillId === policy.skillId || row.skillEntryId === policy.skillId) && row.subSkillId !== 0,
                )
        )
            throw Error('current release model')
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (tokens.length === 2 && tokens[0] === policy.condition && uint(tokens[1]) && tokens[1] > 0)
                    targets.add(BigInt(tokens[1]))
        result = { targets, indices: new Set(policy.indices) }
    } catch {
        diagnose('current-release-model-unavailable')
    }
    models.set(tables, result)
    return result
}
function progress(state) {
    const row = readSkillUseProgress(
        state,
        'cathbelleReleaseProgress',
        (s) => ({ version: 1, ownerId: s.player.basic_info.id, counts: {}, noticeRevision: 0 }),
        diagnose,
    )
    if (!row) return null
    if (
        row.ownerId !== state.player.basic_info.id ||
        !uint(row.ownerId) ||
        !row.ownerId ||
        !uint(row.noticeRevision ?? 0) ||
        (row.noticeRevision ?? 0) === 0xffffffff
    ) {
        diagnose('invalid-committed-owner-or-revision')
        return null
    }
    return row
}
export function cathbelleReleaseRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === policy.condition &&
        uint(tokens[1]) &&
        tokens[1] > 0 &&
        !!model(tables)
    )
}
export function cathbelleReleaseValue(tables, state, tokens) {
    if (!cathbelleReleaseRule(tables, tokens)) return null
    const row = progress(state)
    if (!row) return null
    const n = BigInt(row.counts[policy.condition] ?? '0')
    return Number(n > 0xffffffffn ? 0xffffffffn : n)
}
export function recordCathbelleRelease(c, hero, request) {
    if (
        !hero ||
        hero.conf_id !== policy.heroId ||
        request.skill?.skill_id !== policy.skillId ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel
    )
        return false
    try {
        const source = model(c.tables)
        if (!source?.indices.has(request.skill.index)) return false
        const manager = activeFormationManager(c.state),
            group = manager?.groups.find((g) => g.id === manager.cur_group)
        if (!group?.heros.some((slot) => slot.hero_id === hero.guid)) return false
        // This configured release is a published backup, not an equipped
        // input slot. Keep existing equipped-start statistics unchanged.
        const definition = heroBattleConfig(c.tables, hero) ?? c.tables.find('hero', hero.conf_id)
        if (
            !String(definition?.backupSkillList ?? '')
                .split('|')
                .map(Number)
                .includes(policy.skillId)
        )
            return false
        const before = progress(c.state)
        if (!before) return false
        if (
            !countAcceptedSkillUse(c, {
                field: 'cathbelleReleaseProgress',
                actor: hero.guid,
                request,
                slot: policy.condition,
                readProgress: () => before,
                diagnose,
            })
        )
            return false
        const next = c.state.cathbelleReleaseProgress,
            previous = BigInt(before.counts[policy.condition] ?? '0'),
            current = BigInt(next.counts[policy.condition]),
            unfinished = [...source.targets].some((target) => previous < target),
            crossed = [...source.targets].some((target) => previous < target && current >= target)
        if (crossed) c.state.cathbelleReleaseProgress = { ...next, noticeRevision: (before.noticeRevision ?? 0) + 1 }
        return unfinished
    } catch {
        diagnose('accepted-release-unavailable')
        return false
    }
}
