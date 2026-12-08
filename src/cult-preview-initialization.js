import { checkedCultPreparation } from './cult-formation.js'
import { heroModules, petModules } from './battle.js'
import { expandBattleReport, u64 } from './combat-state.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { arenaConfiguredInjections as configuredInjections } from './npc-kibo-elements.js'

const catalogs = new WeakMap()

// The native pre-examination page creates these entities before9610. They
// may initialize visuals/passives, but are not active combat or owned actors.
export function cultPreviewRoster(c) {
    const p = c.state.cultTrialPreparation
    if (
        !p ||
        c.state.cultTrial ||
        c.state.abyssRun ||
        c.state.entrust?.run ||
        c.state.storyCampaign ||
        c.state.multiCampaign
    )
        return null
    const row = c.activityCatalog.rows.find((row) => row.id === p.activity_id && row.type === 60),
        g = c.state.activities?.[p.activity_id]?.growup,
        config = row && c.activityCatalog.growup.config(row.systemId)
    if (
        !config ||
        c.state.world.map_id !== config.sceneID ||
        String(g?.guid) !== p.run_guid ||
        g?.cur_stage !== p.stage ||
        g.cur_growup_trail_stage !== p.stage ||
        !c.activityCatalog.active(row, c.state, c.now)
    )
        return null
    return checkedCultPreparation(c, p)
}

function passiveSkills(c, roster) {
    let cache = catalogs.get(roster)
    if (cache?.tables === c.tables) return cache.skills
    const heroes = roster.heroes.map((hero) => heroModules(c.tables, c.state, hero)),
        modules = [...heroes, ...roster.pets.map((pet) => petModules(c.tables, c.state, pet, heroes))],
        skills = new Map(
            modules.map((actor) => [
                actor.hero_guid,
                new Set(
                    actor.modules
                        .flatMap((m) => m.sub_modules)
                        .flatMap((m) => m.skills?.skills ?? [])
                        .map((s) => s.skill_id)
                        .filter((id) => c.tables.find('skill', id)?.skillType === 1),
                ),
            ]),
        )
    catalogs.set(roster, { tables: c.tables, skills })
    return skills
}

export function cultPreviewSkill(c, request, stopping = false) {
    const roster = cultPreviewRoster(c),
        id = u64(request.unit_id)
    if (!roster || ![...roster.heroes, ...roster.pets].some((actor) => actor.guid === id)) return false
    const skill = stopping ? Number(u64(request.skill_id)) : request.skill?.skill_id,
        verify = request.verify_info
    ensure(
        verify && (stopping || u64(verify.battle_index) !== '0') && passiveSkills(c, roster).get(id)?.has(skill),
        'Cultivation preview only accepts verified passive initialization',
        ErrorCode.InvalidArgument,
    )
    // One-way11100/11102 require no invented ACK. Do not record casts, spend
    // SP, count achievements or activate a battle for the preview scene.
    return true
}

export function cultPreviewReport(c, request) {
    const roster = cultPreviewRoster(c)
    if (!roster) return false
    const ids = new Set([...roster.heroes, ...roster.pets].map((actor) => actor.guid)),
        rows = expandBattleReport(request)
    if (
        !rows.some((row) =>
            [
                row.hurt_info?.from_id,
                row.hurt_info?.tar_id,
                row.element_info?.tar_id,
                row.element_info?.buff?.creator_id,
                row.attr_change?.uuid,
            ].some((id) => ids.has(id)),
        )
    )
        return false
    const skills = passiveSkills(c, roster),
        player = ((24n << 56n) | BigInt(c.id)).toString(),
        issued = new Set(
            (c.state.cultAbilityElements?.elements ?? [])
                .filter((e) => e.executor_id === String(c.id))
                .map((e) => e.element_conf_id),
        ),
        origins = { ...(roster.ability_origins ?? {}) }
    let changed = false
    for (const row of rows) {
        const e = row.element_info,
            b = e?.buff
        ensure(
            e && !row.hurt_info && !row.attr_change && [1, 2, 3, 7, 10].includes(e.op),
            'Cultivation preview cannot submit combat damage or attributes',
            ErrorCode.InvalidArgument,
        )
        // Current BuffService.CovertUidToFightUid encodes the Player asFO24.
        // WorldBuffManager propagates the issued player ability to preview
        // heroes/pets; its configured child inherits that same creator.
        if (
            ids.has(e.tar_id) &&
            b?.creator_id === player &&
            b.executor_id === e.tar_id &&
            b.attacker_id === player &&
            b.source_id === player
        ) {
            if ([1, 7, 10].includes(e.op)) {
                const parent = origins[e.parentUniqueId],
                    root = issued.has(b.cfg_id) && (!e.parentUniqueId || e.parentUniqueId === '0'),
                    child =
                        parent &&
                        parent.target === e.tar_id &&
                        issued.has(parent.root) &&
                        configuredInjections(parent.config, b.cfg_id).status === 'configured'
                ensure(
                    b.from_type === 1 && b.from_params === 0 && (root || child),
                    'Cultivation preview ability has no issued configured source',
                    ErrorCode.InvalidArgument,
                )
                ensure(e.uniqueId !== '0', 'Cultivation preview ability identity is missing', ErrorCode.InvalidArgument)
                origins[e.uniqueId] = { target: e.tar_id, config: b.cfg_id, root: root ? b.cfg_id : parent.root }
                changed = true
            } else if (e.op === 2) {
                if (origins[e.uniqueId]) {
                    delete origins[e.uniqueId]
                    changed = true
                }
            }
            // op3 is the native target-local no-UID clearing marker. It has
            // no combat or permanent-actor side effect in this preview path.
            continue
        }
        ensure(
            ids.has(b?.creator_id ?? e.tar_id),
            'Cultivation preview element has no prepared source',
            ErrorCode.InvalidArgument,
        )
        if ([1, 7, 10].includes(e.op))
            ensure(
                b?.from_type === 1 && skills.get(b.creator_id)?.has(b.from_params),
                'Cultivation preview element is not from a prepared passive',
                ErrorCode.InvalidArgument,
            )
    }
    if (changed) {
        const entries = Object.entries(origins)
        c.state.cultTrialPreparation = { ...roster, ability_origins: Object.fromEntries(entries.slice(-512)) }
    }
    // These local initialization deltas have no battle/remote consumers yet.
    // Accept their transport without importing buffs into the permanent team.
    return true
}
