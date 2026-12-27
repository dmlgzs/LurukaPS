import { assistantLevel } from './growup-cycle.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { assistantLevels, growupEffects, growupStatus } from './growup-definition-index.js'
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
