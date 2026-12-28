import { assistantLevel } from './growup-cycle.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const definitions = new WeakMap()
function levels(system, assistant) {
    let map = definitions.get(system.tables)
    if (!map) {
        map = new Map()
        for (const row of system.tables.get('game_events_cul_assistlevel')) {
            if (!map.has(row.assisId)) map.set(row.assisId, [])
            map.get(row.assisId).push(row)
        }
        for (const rows of map.values()) rows.sort((a, b) => a.bondLevel - b.bondLevel)
        definitions.set(system.tables, map)
    }
    return map.get(assistant.assist_char_id) ?? []
}
export function changeGrowupAssistantBond(system, g, id, assistant, points) {
    ensure(
        Number.isSafeInteger(points) &&
            Number.isSafeInteger(assistant.bond) &&
            assistant.bond >= 0 &&
            assistant.bond + points <= 0xffffffff,
        'Invalid cultivation assistant bond change',
        ErrorCode.GameConfig,
    )
    const previous = assistantLevel(system, assistant).bondLevel
    assistant.bond = Math.max(0, assistant.bond + points)
    const next = assistantLevel(system, assistant).bondLevel
    // Training, encounters and permanent initial perks share the same level
    // transition. Grant every passed row, including intermediate milestones.
    for (const row of levels(system, assistant))
        if (row.bondLevel > previous && row.bondLevel <= next) system.effects(g, id, row.lvlupeffect)
}

export function repairGrowupAssistantEffects(system, entry, g, id) {
    if (!g.cur_starting_id || ![1, 2, 3].includes(g.cur_stage)) return
    const runtime = (entry.growupRuntime ??= {})
    if (runtime.assistantEffectsReconciled === g.guid) return
    const effects = new Map(system.tables.get('game_events_cul_effect').map((row) => [row.Id, row])),
        statuses = new Map(
            system.tables
                .get('game_events_cul_status')
                .filter((row) => row.activityid === id)
                .map((row) => [row.statusID, row]),
        )
    for (const assistant of g.assist_chars) {
        const level = assistantLevel(system, assistant).bondLevel
        for (const row of levels(system, assistant)) {
            if (row.bondLevel > level) break
            for (const effectId of String(row.lvlupeffect).split('|').filter(Boolean).map(Number)) {
                const effect = effects.get(effectId)
                if (effect?.type !== 10) continue
                for (const statusId of String(effect.param).split('|').filter(Boolean).map(Number)) {
                    const status = statuses.get(statusId)
                    // Only current whole-run traits are recoverable from bond
                    // totals. Never refund expired charges or timed benefits.
                    if (
                        status?.duration === 999 &&
                        status.charge === 0 &&
                        !g.growup_status.some((s) => s.status_id === statusId)
                    )
                        system.effects(g, id, effectId)
                }
            }
        }
    }
    runtime.assistantEffectsReconciled = g.guid
}
