import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/combo-progress-policy.json' with { type: 'json' }
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    maximum = 0xffffffffffffffffn,
    initial = Object.freeze({ version: 1, revision: 0, maxCount: 0, maxDamage: '0' }),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[combo-progress] ' + JSON.stringify({ reason, action: 'preserve-combo-skip-unproven-statistic' }))
    } catch {}
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled === true &&
        policy.officiallyVerified === false &&
        policy.source === 'matched-current-player-combo-start-end' &&
        policy.aggregation === 'lifetime-independent-count-and-damage-peaks' &&
        policy.scope === 'same-connection-map-entry-non-shared' &&
        policy.damage === 'native-end-reported-uint64-not-effective-hp-loss' &&
        policy.history === 'new-matched-completions-only'
    )
}
function u64(value) {
    return typeof value === 'string' && value.length <= 20 && /^(0|[1-9]\d*)$/.test(value) && BigInt(value) <= maximum
}
function progress(state) {
    const root = state.comboProgress
    if (root === undefined) return initial
    if (
        !root ||
        typeof root !== 'object' ||
        Array.isArray(root) ||
        root.version !== 1 ||
        !Number.isSafeInteger(root.revision) ||
        root.revision < 0 ||
        !uint(root.maxCount) ||
        !u64(root.maxDamage)
    ) {
        diagnose('invalid-committed-peaks')
        return null
    }
    return root
}
export function comboProgressRule(tables, tokens) {
    if (!enabled() || !Array.isArray(tokens) || tokens.length !== 2 || !tokens.every(uint) || tokens[1] === 0)
        return false
    const name = tokens[0] === 15053 ? 'ComboNum' : tokens[0] === 15054 ? 'ComboDamage' : null
    return name !== null && tables.find('common_condition', tokens[0])?.name === name
}
export function comboProgressValue(tables, state, tokens) {
    if (!comboProgressRule(tables, tokens)) return null
    const root = progress(state)
    if (!root) return null
    if (tokens[0] === 15053) return root.maxCount
    const damage = BigInt(root.maxDamage)
    return Number(damage > 0xffffffffn ? 0xffffffffn : damage)
}
export function playerComboStartScope(c) {
    if (!enabled() || c.state.sharedTeamRun) return undefined
    try {
        return currentBulletSourceScope(c)
    } catch {
        diagnose('start-scope-unavailable')
        return undefined
    }
}
// The existing handler has already normalized the end payload and closed its
// telemetry. Only the prior active, same-entry start qualifies this native
// result. There is no hit-series reconstruction or implicit deadline here.
export function recordPlayerComboCompletion(c, previous, report) {
    if (!enabled() || c.state.sharedTeamRun || previous?.active !== true || previous.source_scope === undefined)
        return false
    try {
        if (!sameBulletSourceScope(previous.source_scope, currentBulletSourceScope(c))) {
            diagnose('end-scope-not-current')
            return false
        }
        if (
            !uint(report.count) ||
            !u64(report.reported_damage) ||
            (report.count === 0 && report.reported_damage !== '0')
        ) {
            diagnose('invalid-native-result')
            return false
        }
        const root = progress(c.state)
        if (!root || root.revision === Number.MAX_SAFE_INTEGER) return false
        const count = Math.max(root.maxCount, report.count),
            damage = BigInt(root.maxDamage) > BigInt(report.reported_damage) ? root.maxDamage : report.reported_damage
        if (count === root.maxCount && damage === root.maxDamage) return false
        markAchievementSource(c.state, 'player-combo')
        c.state.comboProgress = {
            version: 1,
            revision: root.revision + 1,
            maxCount: count,
            maxDamage: damage,
            last: { map_id: c.state.world.map_id, count: report.count, damage: report.reported_damage, time: c.now },
        }
        return true
    } catch {
        diagnose('completion-source-unavailable')
        return false
    }
}
