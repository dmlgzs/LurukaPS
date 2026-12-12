import policy from '../configs/dungeon-entry-cooldown-policy.json' with { type: 'json' }
import { activeFormationManager } from './trial-actors.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const logicIndices = new WeakMap()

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
    const manager = activeFormationManager(c.state),
        group = manager?.groups.find((entry) => entry.id === manager.cur_group),
        actors = new Map(attributes.map((actor) => [actor.hero_guid, actor]))
    ensure(group?.heros.length, 'Dungeon entry formation is unavailable', ErrorCode.GameConfig)
    const ids = new Set(group.heros.flatMap((slot) => [slot.hero_id, slot.pet_id]).filter((id) => id && id !== '0'))
    return [...ids].map((guid) => {
        const actor = actors.get(guid)
        ensure(actor, 'Dungeon entry actor attributes are unavailable', ErrorCode.GameConfig)
        const skills = new Set(
            actor.modules.flatMap((module) =>
                module.sub_modules.flatMap((sub) => (sub.skills?.skills ?? []).map((skill) => skill.skill_id)),
            ),
        )
        return readySkillSnapshot(c.tables, guid, skills)
    })
}

// Snapshot only the supplied actor. The arena trainer has its own skill
// roster and must not clear the ordinary formation's cooldown ledger.
export function readySkillSnapshot(tables, guid, skills) {
    if (!logicIndices.has(tables))
        logicIndices.set(tables, new Map(tables.get('skillsub_logic').map((row) => [row.skillId, row])))
    const logic = logicIndices.get(tables)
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
