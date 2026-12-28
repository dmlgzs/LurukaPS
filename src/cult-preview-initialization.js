import { checkedCultPreparation } from './cult-formation.js'
import { heroModules, petModules } from './battle.js'
import { ornamentSkills } from './hero-equipment.js'
import { u64 } from './combat-state.js'
import { isRetiredTrialActor } from './trial-actors.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { cultAbilityMetadata, cultAbilityInjection, cultAbilityCopyTarget } from './cult-ability-config.js'

const catalogs = new WeakMap()
const abilityCatalogs = new WeakMap()
const initializationCatalogs = new WeakMap()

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
    let cache = catalogs.get(roster.heroes)
    if (cache?.tables === c.tables) return cache.skills
    let automatic = initializationCatalogs.get(c.tables)
    if (!automatic) {
        // Current ESkillType: Passive6 / ValuesChangeOnly7. The skill table's
        // skillType and mapped slot classify different things and also include
        // attacks. The actual logic table is keyed by skillId rather than id.
        automatic = new Set(
            c.tables
                .get('skillsub_logic')
                .filter((row) => [6, 7].includes(row.skillLogicType))
                .map((row) => row.skillId),
        )
        initializationCatalogs.set(c.tables, automatic)
    }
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
                        .filter((id) => automatic.has(id)),
                ),
            ]),
        )
    // Older preview entities may still finish initializing their exact set
    // value skills after 10006 switched to sending their flat bonuses.
    for (const hero of roster.heroes)
        for (const { skill_id } of ornamentSkills(c.tables, c.state, hero))
            if (automatic.has(skill_id)) skills.get(hero.guid).add(skill_id)
    catalogs.set(roster.heroes, { tables: c.tables, skills })
    return skills
}

// This is a preview transport admission, not proof that a combat trigger ran.
// Current equipment value skills and issued player effects may initialize in
// one batch, or flush their child in a later batch after a rejected packet.
function abilityRoots(roster, issued) {
    const signature = [...issued].sort((a, b) => a - b).join(','),
        cached = abilityCatalogs.get(roster.heroes)
    if (cached?.signature === signature) return cached.roots
    const roots = new Map([...issued].map((id) => [id, id])),
        queue = [...issued]
    for (let i = 0; i < queue.length; i++) {
        ensure(queue.length <= 4096, 'Cultivation ability graph exceeds limits', ErrorCode.GameConfig)
        const parent = queue[i],
            metadata = cultAbilityMetadata(parent)
        if (metadata.status !== 'resolved') continue
        for (const edge of metadata.injections) {
            if (edge.status !== 'resolved' || roots.has(edge.config_id)) continue
            roots.set(edge.config_id, roots.get(parent))
            queue.push(edge.config_id)
        }
    }
    abilityCatalogs.set(roster.heroes, { signature, roots })
    return roots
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
    // Only configured passive/value logic qualifies, including accessory sets
    // and inherent pet passives regardless of their mapped slot.
    // One-way11100/11102 require no invented ACK. Do not record casts, spend
    // SP, count achievements or activate a battle for the preview scene.
    return true
}

export function cultPreviewReport(c, rows) {
    const roster = cultPreviewRoster(c)
    if (!roster) return null
    const ids = new Set([...roster.heroes, ...roster.pets].map((actor) => actor.guid)),
        player = ((24n << 56n) | BigInt(c.id)).toString(),
        issued = new Set(
            (c.state.cultAbilityElements?.elements ?? [])
                .filter((e) => e.executor_id === String(c.id))
                .map((e) => e.element_conf_id),
        ),
        allowed = abilityRoots(roster, issued),
        origins = { ...(roster.ability_origins ?? {}) },
        playerElements = new Set(
            Object.entries(origins)
                .filter(([, value]) => value.target === player)
                .map(([id]) => id),
        ),
        handled = new Set()
    // Native layer snapshots may precede their add in the same flush. This
    // classification does not grant the addition: it is still validated below.
    for (const row of rows) {
        const e = row.element_info
        if (
            e &&
            [1, 7, 10].includes(e.op) &&
            e.tar_id === player &&
            e.buff?.creator_id === player &&
            allowed.has(e.buff.cfg_id)
        )
            playerElements.add(e.uniqueId)
    }
    let skills
    let changed = false
    for (const row of rows) {
        // Match the ordinary reducer's retired-actor semantics before the
        // preview source gate too. Late initialization is not a new grant.
        if (
            row.element_info?.op !== 2 &&
            [
                row.hurt_info?.from_id,
                row.hurt_info?.tar_id,
                row.element_info?.tar_id,
                row.element_info?.buff?.creator_id,
                row.attr_change?.uuid,
            ].some((id) => id && !ids.has(id) && isRetiredTrialActor(c.state, id))
        ) {
            handled.add(row)
            continue
        }
        const e = row.element_info,
            b = e?.buff,
            playerLocal =
                e?.tar_id === player &&
                (playerElements.has(e.uniqueId) || (e.uniqueId === '0' && playerElements.size > 0)),
            cleanup = e?.op === 2 && (ids.has(e.tar_id) || isRetiredTrialActor(c.state, e.tar_id) || playerLocal),
            preview = [
                row.hurt_info?.from_id,
                row.hurt_info?.tar_id,
                e?.tar_id,
                row.attr_change?.uuid,
                ...(e?.op === 2 ? [] : [b?.creator_id]),
            ].some((id) => ids.has(id))
        if (!cleanup && !preview && !playerLocal) continue
        handled.add(row)
        ensure(
            e && !row.hurt_info && !row.attr_change && [1, 2, 3, 7, 10].includes(e.op),
            'Cultivation preview cannot submit combat damage or attributes',
            ErrorCode.InvalidArgument,
        )
        // BroadcastBuffOpeDel060006e1 carries target/executor/UID only; it does
        // not carry a passive source. Delete and layer sync act on that target,
        // including teardown from a retired or differently-created element.
        if (cleanup || (e.op === 3 && (ids.has(e.tar_id) || playerLocal))) {
            if (e.op === 2 && origins[e.uniqueId]) {
                ensure(
                    origins[e.uniqueId].target === e.tar_id,
                    'Cultivation preview element belongs to another target',
                    ErrorCode.InvalidArgument,
                )
                delete origins[e.uniqueId]
                changed = true
            }
            continue
        }
        // Current BuffService.CovertUidToFightUid encodes the Player asFO24.
        // WorldBuffManager propagates the issued player ability to preview
        // heroes/pets; its configured child inherits that same creator.
        if (
            (ids.has(e.tar_id) || e.tar_id === player) &&
            b?.creator_id === player &&
            b.executor_id === e.tar_id &&
            b.attacker_id === player &&
            b.source_id === player
        ) {
            if ([1, 7, 10].includes(e.op)) {
                const parent = origins[e.parentUniqueId],
                    root = issued.has(b.cfg_id) && (!e.parentUniqueId || e.parentUniqueId === '0'),
                    declaredParent = e.verify_info?.source_type === 2 ? Number(e.verify_info.source_id) : 0,
                    declaredRoot = allowed.get(declaredParent),
                    child =
                        parent &&
                        parent.target === e.tar_id &&
                        issued.has(parent.root) &&
                        cultAbilityInjection(parent.config, b.cfg_id),
                    // SyncTeamElement copies Player effects with1000/1001 to
                    // heroes and1000/1002 to pets. CopyAllDataTo preserves the
                    // real parent UID but does not copy/reset verify fields;
                    // a reused ChangePropertyElement may still declare750.
                    teamChild =
                        e.op === 1 &&
                        e.uniqueId !== e.parentUniqueId &&
                        ids.has(e.tar_id) &&
                        parent?.target === player &&
                        issued.has(parent.root) &&
                        cultAbilityInjection(parent.config, b.cfg_id) &&
                        cultAbilityCopyTarget(
                            b.cfg_id,
                            roster.heroes.some((hero) => hero.guid === e.tar_id),
                        ),
                    configuredChild =
                        !parent &&
                        e.parentUniqueId &&
                        e.parentUniqueId !== '0' &&
                        declaredRoot &&
                        cultAbilityInjection(declaredParent, b.cfg_id)
                ensure(
                    b.from_type === 1 && (b.from_params ?? 0) === 0 && (root || child || teamChild || configuredChild),
                    'Cultivation preview ability has no issued configured source',
                    ErrorCode.InvalidArgument,
                )
                ensure(e.uniqueId !== '0', 'Cultivation preview ability identity is missing', ErrorCode.InvalidArgument)
                origins[e.uniqueId] = {
                    target: e.tar_id,
                    config: b.cfg_id,
                    root: root ? b.cfg_id : child || teamChild ? parent.root : declaredRoot,
                    ...(teamChild ? { via: 'player-team-copy', parent: e.parentUniqueId } : {}),
                }
                changed = true
            } else if (e.op === 2) {
                if (origins[e.uniqueId]) {
                    delete origins[e.uniqueId]
                    changed = true
                }
            }
            // These target-local snapshots have no permanent-actor side effect.
            continue
        }
        ensure(
            ids.has(b?.creator_id ?? e.tar_id),
            'Cultivation preview element has no prepared source',
            ErrorCode.InvalidArgument,
        )
        if ([1, 7, 10].includes(e.op))
            ensure(
                b?.from_type === 1 && (skills ??= passiveSkills(c, roster)).get(b.creator_id)?.has(b.from_params),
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
    return handled.size ? handled : null
}
