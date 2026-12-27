import { assistantLevel } from './growup-cycle.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { assistantLevels, growupDefinitions, growupEffects, growupStatus } from './growup-definition-index.js'

// LOCAL: the table gives the inclusive Kibo range, not its distribution.
// Only the participants in this training draw. Event grants use their own amounts.
export function trainingBondGain(system, row, assistantId, bonuses, randomInt) {
    let base = row.addBond
    if (system.trainingBondPolicy.uniformKiboRange) {
        const assistant = growupDefinitions(system.tables).assistants.get(assistantId)
        ensure(
            assistant?.systemId === row.systemId && [1, 2].includes(assistant.assisttype),
            'Unknown training assistant kind',
            ErrorCode.ActivityInvalidGrowUpConf,
        )
        if (assistant.assisttype === 2) {
            const range = String(row.addBondkibo)
            const [low, high] = range.split('|').map(Number)
            ensure(
                /^\d+\|\d+$/.test(range) &&
                    Number.isSafeInteger(low) &&
                    low >= 0 &&
                    Number.isSafeInteger(high) &&
                    high >= low &&
                    high <= 0xffffffff,
                'Invalid Kibo training bond range',
                ErrorCode.ActivityInvalidGrowUpConf,
            )
            base = low === high ? low : low + randomInt(high - low + 1)
            ensure(
                Number.isSafeInteger(base) && base >= low && base <= high,
                'Invalid Kibo bond roll',
                ErrorCode.InvalidLogic,
            )
        }
    }
    const modifier = 10000 + (bonuses.get(0) ?? 0) + (bonuses.get(assistantId) ?? 0)
    return Math.trunc((base * modifier) / 10000)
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
    for (const row of assistantLevels(system.tables, assistant.assist_char_id))
        if (row.bondLevel > previous && row.bondLevel <= next) system.effects(g, id, row.lvlupeffect)
}

export function repairGrowupAssistantEffects(system, entry, g, id) {
    if (!g.cur_starting_id || ![1, 2, 3].includes(g.cur_stage)) return
    const runtime = (entry.growupRuntime ??= {})
    if (runtime.assistantEffectsReconciled === g.guid) return
    const effects = growupEffects(system.tables)
    for (const assistant of g.assist_chars) {
        const level = assistantLevel(system, assistant).bondLevel
        for (const row of assistantLevels(system.tables, assistant.assist_char_id)) {
            if (row.bondLevel > level) break
            for (const effectId of String(row.lvlupeffect).split('|').filter(Boolean).map(Number)) {
                const effect = effects.get(effectId)
                if (effect?.type !== 10) continue
                for (const statusId of String(effect.param).split('|').filter(Boolean).map(Number)) {
                    const status = growupStatus(system.tables, statusId, id)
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
