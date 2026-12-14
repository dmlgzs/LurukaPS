import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/overlimit-damage-policy.json' with { type: 'json' }
import { currentServerDamageElement } from './combat-break.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    maximum = 0xffffffffffffffffn,
    initial = Object.freeze({ version: 1, counts: Object.freeze({}), revision: 0, noticeRevision: 0 }),
    milestones = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[overlimit-damage] ' + JSON.stringify({ reason, action: 'preserve-hp-skip-unproven-statistic' }))
    } catch {}
}
const enabled = () =>
    policy.version === 1 &&
    policy.origin === 'LOCAL' &&
    policy.enabled === true &&
    policy.officiallyVerified === false &&
    policy.condition === 15052 &&
    policy.damageType === 10 &&
    policy.source === 'accepted-hostile-hp-loss-with-current-correlated-damage-element' &&
    policy.count === 'one-per-applied-positive-index-hurt-target' &&
    policy.batch === 'once-per-battle-report' &&
    policy.history === 'new-qualified-hurts-only'
function progress(state) {
    const root = state.overlimitDamageProgress
    if (root === undefined) return initial
    if (
        !root ||
        typeof root !== 'object' ||
        Array.isArray(root) ||
        root.version !== 1 ||
        !root.counts ||
        typeof root.counts !== 'object' ||
        Array.isArray(root.counts) ||
        !Number.isSafeInteger(root.revision) ||
        root.revision < 0 ||
        !Number.isSafeInteger(root.noticeRevision) ||
        root.noticeRevision < 0 ||
        root.noticeRevision > root.revision ||
        !Object.entries(root.counts).every(
            ([key, value]) =>
                /^[0-9]$/.test(key) &&
                typeof value === 'string' &&
                value.length <= 20 &&
                /^(0|[1-9]\d*)$/.test(value) &&
                BigInt(value) <= maximum,
        )
    ) {
        diagnose('invalid-committed-counts')
        return null
    }
    const sum = Object.entries(root.counts).reduce(
        (total, [key, value]) => (key === '0' ? total : total + BigInt(value)),
        0n,
    )
    if (BigInt(root.counts[0] ?? '0') !== (sum > maximum ? maximum : sum)) {
        diagnose('inconsistent-total-count')
        return null
    }
    return root
}
export function overlimitDamageRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 15052 &&
        tokens[1] <= 9 &&
        tokens[2] > 0 &&
        tables.find('common_condition', 15052)?.name === 'ElementDamage'
    )
}
export function overlimitDamageValue(tables, state, tokens, facts = new Map()) {
    if (!overlimitDamageRule(tables, tokens)) return null
    const key = 'overlimit-damage-committed-facts'
    if (!facts.has(key)) facts.set(key, progress(state))
    const root = facts.get(key)
    if (!root) return null
    const count = BigInt(root.counts[tokens[1]] ?? '0')
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
// Called only for an owned, hostile, actually applied HP loss after the
// ordinary actor/life/damage-receipt checks. Missing metadata never blocks HP.
export function overlimitDamageElement(c, hurt) {
    if (!enabled() || !(hurt?.hp_change < 0) || !(hurt.dmg_inc_id > 0)) return null
    try {
        const matched = currentServerDamageElement(c, hurt, policy.damageType),
            config = matched?.config,
            element = config?.damageElementalType
        if (config?.damageType !== policy.damageType) return null
        if (!uint(element) || element < 1 || element > 9) {
            diagnose('unsupported-overlimit-element')
            return null
        }
        return element
    } catch {
        diagnose('current-damage-element-unavailable')
        return null
    }
}
function thresholds(tables) {
    if (!milestones.has(tables)) {
        const targets = []
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (overlimitDamageRule(tables, tokens)) targets.push([tokens[1], BigInt(tokens[2])])
        milestones.set(tables, targets)
    }
    return milestones.get(tables)
}
export function recordOverlimitDamageReport(c, batch) {
    if (!enabled() || c.state.sharedTeamRun || c.state.combat?.npcDuel || !(batch instanceof Map) || !batch.size)
        return false
    const old = progress(c.state)
    if (!old || old.revision === Number.MAX_SAFE_INTEGER) return false
    const counts = { ...old.counts }
    let added = 0n,
        changed = false
    for (const [element, amount] of batch) {
        if (!uint(element) || element < 1 || element > 9 || typeof amount !== 'bigint' || amount <= 0n) {
            diagnose('invalid-report-batch')
            return false
        }
        const before = BigInt(counts[element] ?? '0'),
            next = before + amount > maximum ? maximum : before + amount
        counts[element] = String(next)
        added += next - before
        changed ||= next !== before
    }
    if (!changed) return false
    const total = BigInt(counts[0] ?? '0') + added
    counts[0] = String(total > maximum ? maximum : total)
    let notify = false
    try {
        notify = thresholds(c.tables).some(
            ([element, target]) =>
                BigInt(old.counts[element] ?? '0') < target && BigInt(counts[element] ?? '0') >= target,
        )
    } catch {
        diagnose('current-achievement-targets-unavailable')
    }
    markAchievementSource(c.state, 'overlimit-damage')
    c.state.overlimitDamageProgress = {
        ...old,
        counts,
        revision: old.revision + 1,
        noticeRevision: old.noticeRevision + Number(notify),
    }
    return true
}
