import { markAchievementSource } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { isPlayerDamageSource } from './damage-owner.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'

const maximum = 0xffffffffffffffffn
const record = (value) => value && typeof value === 'object' && !Array.isArray(value)
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

export function enemyBreakRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 13086 &&
        tokens[1] === 0 &&
        tokens[2] > 0 &&
        tables.find('common_condition', 13086)?.name === 'EnemyBreak'
    )
}
function progress(state) {
    const root = state.enemyBreakProgress
    if (root === undefined) return { version: 1, revision: 0, count: '0' }
    ensure(
        record(root) &&
            root.version === 1 &&
            Number.isSafeInteger(root.revision) &&
            root.revision >= 0 &&
            typeof root.count === 'string' &&
            root.count.length <= 20 &&
            /^(0|[1-9]\d*)$/.test(root.count) &&
            BigInt(root.count) <= maximum,
        'Malformed committed enemy Break progress',
        ErrorCode.GameConfig,
    )
    return root
}
export function enemyBreakValue(tables, state, tokens) {
    if (!enemyBreakRule(tables, tokens)) return null
    const count = BigInt(progress(state).count)
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}

// Invoked only after the server accepts a positive-point -> full-Break edge.
// Snapshots/timers and the dynamic-toughness weak_break_times are not facts.
export function recordEnemyBreak(tables, state, id, previous, next) {
    const battle = state.combat,
        activation = battle?.enemyActivations?.[combatEnemyRoot(id)]
    if (
        state.sharedTeamRun ||
        battle?.npcDuel ||
        battle?.map_id !== state.world.map_id ||
        !activation?.active ||
        activation.generation !== next.generation ||
        battle.serverBreaks?.[id] !== next ||
        !Number.isFinite(previous.value) ||
        previous.value <= 0 ||
        [1, 2].includes(previous.weak_state) ||
        next.weak_state !== 1 ||
        next.value !== 0 ||
        !(battle.entities?.[id]?.hp > 0) ||
        !isPlayerDamageSource(state, next.attacker)
    )
        return false
    ensure(
        uint(battle.runtimeEpoch) &&
            battle.runtimeEpoch > 0 &&
            Number.isSafeInteger(next.generation) &&
            next.generation > 0 &&
            Number.isSafeInteger(next.start_ms) &&
            next.start_ms > 0 &&
            (battle.enemyBreakAchievementReceipts === undefined || record(battle.enemyBreakAchievementReceipts)),
        'Malformed accepted enemy Break identity',
        ErrorCode.GameConfig,
    )
    const key = `${battle.runtimeEpoch}:${next.generation}:${next.start_ms}`
    if (battle.enemyBreakAchievementReceipts?.[id] === key) return false
    const old = progress(state),
        count = BigInt(old.count)
    if (count === maximum) return false
    ensure(old.revision < Number.MAX_SAFE_INTEGER, 'Enemy Break revision exhausted', ErrorCode.GameConfig)
    // Own both borrowed branches so an encode/transaction failure cannot leak.
    battle.enemyBreakAchievementReceipts = { ...battle.enemyBreakAchievementReceipts, [id]: key }
    markAchievementSource(state, 'enemy-break')
    state.enemyBreakProgress = { version: 1, revision: old.revision + 1, count: String(count + 1n) }
    return true
}
