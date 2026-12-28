import rules from '../configs/enemy-item-summons.json' with { type: 'json' }
import { currentSummonRecord } from './current-summon-record.js'
import { combatEntityView } from './combat-enemy-lifecycle.js'

// SummonService.OnServerRemoveSummonNtfRsp. Leave the record for the
// client's 11106 and its ordinary effect/hatred cleanup, but stop counting it.
const OVER_LIMIT = 3,
    OUT_OF_BATTLE = 4

function requestRemoval(c, rows, reason) {
    if (!rows.length) return
    const battle = c.state.combat
    const summons = { ...battle.summons }
    for (const row of rows) {
        summons[row.unit_id] = { ...row, removal_reason: reason }
        c.push('SCServerRemoveSummonNtfRsp', { unit_id: row.unit_id, reason })
    }
    battle.summons = summons
}

// Item IDs are server-issued uint64s, so insertion order is creation order,
// including simultaneous casts in the same second.
export function beforeEnemyItemSummon(c, record) {
    if (record.summon_type !== 2 || c.state.combat.npcDuel) return
    const rule = rules[record.config_id]
    if (!rule || BigInt(record.owner_id) >> 56n !== 3n) return
    const battle = c.state.combat
    const owner = combatEntityView(battle, record.owner_id)
    if (owner?.config_id !== rule.enemy || !(owner.hp > 0)) return
    const { element_id, skill_id } = record.info
    // The observed 11104 omits the element. Never infer an anonymous
    // skill's limit from the largest of several different summon effects.
    const limit = element_id ? rule.elements[element_id] : rule.observedLimitBySkill[skill_id]
    if (!limit) return
    const matching = []
    for (const row of Object.values(battle.summons)) {
        if (
            row.owner_id === record.owner_id &&
            row.config_id === record.config_id &&
            row.summon_type === 2 &&
            currentSummonRecord(c, row.unit_id)
        )
            matching.push(row)
    }
    if (matching.length >= limit) requestRemoval(c, matching.slice(0, matching.length - limit + 1), OVER_LIMIT)
}

export function endEnemyItemSummons(c, members) {
    const battle = c.state.combat
    if (!battle?.summons || battle.npcDuel || c.state.sharedTeamRun || battle.summonSession !== c.combatSessionId)
        return
    const retiring = []
    for (const row of Object.values(battle.summons)) {
        const rule = rules[row.config_id]
        if (row.summon_type !== 2 || !rule?.dieWithOutBattle || !members.includes(row.owner_id)) continue
        if (combatEntityView(battle, row.owner_id)?.config_id === rule.enemy && currentSummonRecord(c, row.unit_id))
            retiring.push(row)
    }
    requestRemoval(c, retiring, OUT_OF_BATTLE)
}
