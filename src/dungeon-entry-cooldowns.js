import { skillLogicIndex } from './skill-logic-index.js'
import policy from '../configs/dungeon-entry-cooldown-policy.json' with { type: 'json' }
import { readFormationManager } from './trial-actors.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// LOCAL: called only by fresh single-player dungeon admission/transition.
// Reuse the attribute snapshot so equipment, skin and DNA skills follow the
// actual current tables, rather than guessing active slots from skillType.
export function dungeonEntryCooldowns(c, attributes) {
    ensure(
        policy.version === 1 &&
            typeof policy.enabled === 'boolean' &&
            policy.actors === 'active-formation-heroes-and-pets' &&
            policy.skills === 'published-attribute-modules' &&
            policy.timing === 'before-and-after-scene-entry' &&
            policy.charges === 'skillsub_logic.coolDownCount' &&
            policy.forceFlush === false,
        'Invalid dungeon entry cooldown policy',
        ErrorCode.GameConfig,
    )
    if (!policy.enabled) return []
    if (c.state.combat) delete c.state.combat.heroCooldowns
    const manager = readFormationManager(c.state),
        group = manager?.groups.find((entry) => entry.id === manager.cur_group),
        actors = new Map(attributes.map((actor) => [actor.hero_guid, actor]))
    ensure(group?.heros.length, 'Dungeon entry formation is unavailable', ErrorCode.GameConfig)
    const ids = new Set(group.heros.flatMap((slot) => [slot.hero_id, slot.pet_id]).filter((id) => id && id !== '0'))
    return [...ids].map((guid) => {
        const actor = actors.get(guid)
        ensure(actor, 'Dungeon entry actor attributes are unavailable', ErrorCode.GameConfig)
        return readyActor(c.tables, actor)
    })
}

function readyActor(tables, actor) {
    const skills = new Set(
        actor.modules.flatMap((module) =>
            module.sub_modules.flatMap((sub) => (sub.skills?.skills ?? []).map((skill) => skill.skill_id)),
        ),
    )
    return readySkillSnapshot(tables, actor.hero_guid, skills)
}

// Scene trials are installed after the ordinary party entered. Only carry
// these new actors to this connection's first load confirmation.
const trialKey = 'scene.trialCooldowns'
export function primeTrialCooldowns(c, attributes, ids) {
    if (!policy.enabled) return
    const run = c.state.storyCampaign
    if (run.teaching_id) {
        if (
            !policy.localFreshOrRetry.teaching ||
            run.map_id !== run.scenes[0] ||
            run.pending_teaching_cooldowns !== c.state.trialGroup.current_group_id
        )
            return
        delete run.pending_teaching_cooldowns
    }
    const snapshots = new Map()
    for (const actor of attributes) {
        const guid = actor.hero_guid
        if (!ids.has(guid) || c.state.combat?.heroCooldowns?.actors?.[guid]) continue
        const packet = readyActor(c.tables, actor)
        c.push('CSProtoSkillChgNtf', packet)
        snapshots.set(guid, packet)
    }
    if (snapshots.size)
        c.stageProjection?.(trialKey, {
            instance: run.instance_id,
            map: run.map_id,
            group: c.state.trialGroup.current_group_id,
            snapshots,
        })
}

export function takeTrialCooldowns(c) {
    const pending = c.readProjection?.(trialKey)
    if (!pending) return
    c.stageProjection(trialKey, undefined)
    const run = c.state.storyCampaign
    if (
        !run ||
        run.instance_id !== pending.instance ||
        run.map_id !== pending.map ||
        c.state.world.map_id !== pending.map ||
        c.state.trialGroup?.current_group_id !== pending.group ||
        c.state.trialGroup.current_source !== 'scene'
    )
        return
    return pending.snapshots
}

// Snapshot only the supplied actor. The arena trainer has its own skill
// roster and must not clear the ordinary formation's cooldown ledger.
export function readySkillSnapshot(tables, guid, skills) {
    const logic = skillLogicIndex(tables)
    ensure(
        [...skills].every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff),
        'Malformed dungeon entry skill identity',
        ErrorCode.GameConfig,
    )
    return {
        guid,
        force_flush: false,
        skill_info: [...skills].map((skill_id) => {
            const segment = logic.get(skill_id)?.coolDownCount
            ensure(
                Number.isSafeInteger(segment) && segment >= 0 && segment <= 0xffffffff,
                'Dungeon entry skill charge configuration is unavailable',
                ErrorCode.GameConfig,
            )
            return {
                skill_id,
                begin_time: '0',
                cd: 0,
                cd_time_p: '0',
                // SyncSkillCoolDown assigns segment to currentChargeCount.
                // Clear time while restoring the current table's charges.
                segment,
                self_cd: '0',
                public_cd: '0',
                gcd: '0',
            }
        }),
    }
}
