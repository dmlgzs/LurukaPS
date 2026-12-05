import { createHash } from 'node:crypto'
import { hatchRandom } from './hatch-effects.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    hash = (seed) => createHash('sha256').update(seed).digest('hex'),
    warnings = new Set()
function plans(state) {
    const value = state.eggAffixProbabilityPlans
    ensure(value === undefined || object(value), 'Invalid hatch probability ledger', ErrorCode.GameConfig)
    return value ?? {}
}
export function rollHatchAffixProbability(seed, id, permyriad) {
    ensure(
        typeof seed === 'string' &&
            /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/.test(seed) &&
            uint(id) &&
            id > 0 &&
            uint(permyriad) &&
            permyriad <= 10000,
        'Invalid hatch probability input',
        ErrorCode.GameConfig,
    )
    const roll = hatchRandom(seed + ':affix-probability-v1:' + id)(10000)
    return { roll, triggered: roll < permyriad }
}
function accepted(state, egg, plan, seed) {
    const row = plans(state)[egg.guid]
    ensure(
        object(row) &&
            row.version === 1 &&
            row.model === 'LOCAL-independent-permyriad-per-affix' &&
            uint(row.accepted_at) &&
            row.owner_id === state.player.basic_info.id &&
            row.egg_guid === egg.guid &&
            row.egg_id === egg.configid &&
            row.seed_hash === hash(seed) &&
            Array.isArray(row.decisions) &&
            row.decisions.length === plan.probabilities.length,
        'Accepted hatch probability binding is damaged',
        ErrorCode.GameConfig,
    )
    const ids = new Set()
    for (const d of row.decisions) {
        ensure(object(d), 'Hatch probability decision is damaged', ErrorCode.GameConfig)
        const expected = plan.probabilities.find((r) => r.id === d.id)
        ensure(
            expected && expected.feature === d.feature && !ids.has(d.id),
            'Hatch probability affix identity changed',
            ErrorCode.GameConfig,
        )
        ids.add(d.id)
        const derived = rollHatchAffixProbability(seed, d.id, d.permyriad)
        ensure(
            d.roll === derived.roll && d.triggered === derived.triggered,
            'Hatch probability decision is damaged',
            ErrorCode.GameConfig,
        )
        const key = `${d.id}:${d.permyriad}:${expected.permyriad}`
        if (d.permyriad !== expected.permyriad && !warnings.has(key)) {
            warnings.add(key)
            if (warnings.size > 128) warnings.delete(warnings.values().next().value)
            console.warn(
                '[hatch-probability] ' +
                    JSON.stringify({
                        affix_id: d.id,
                        accepted_permyriad: d.permyriad,
                        current_permyriad: expected.permyriad,
                        action: 'keep-accepted-model',
                    }),
            )
        }
        // Accepted odds are sealed. A later table value is provenance, not a
        // reason to reroll the egg or a global client-version whitelist.
    }
    return row
}
export function sealHatchAffixProbability(c, egg, plan, seed) {
    if (!plan.probabilities?.length) return null
    if (plans(c.state)[egg.guid] !== undefined) return accepted(c.state, egg, plan, seed)
    const row = {
        version: 1,
        owner_id: c.state.player.basic_info.id,
        egg_guid: egg.guid,
        egg_id: egg.configid,
        accepted_at: c.now,
        seed_hash: hash(seed),
        model: 'LOCAL-independent-permyriad-per-affix',
        decisions: plan.probabilities.map((r) => ({ ...r, ...rollHatchAffixProbability(seed, r.id, r.permyriad) })),
    }
    c.state.eggAffixProbabilityPlans = { ...plans(c.state), [egg.guid]: row }
    return row
}
export function resolvedHatchAffixProbability(state, egg, plan, seed) {
    if (!plan.probabilities?.length) {
        ensure(
            state.eggGenerationVersions?.[egg.guid] !== 3,
            'Probability hatch lost its affix model',
            ErrorCode.GameConfig,
        )
        return plan
    }
    const row = accepted(state, egg, plan, seed),
        result = { ...plan },
        triggered = new Set(plan.triggered)
    for (const d of row.decisions)
        if (d.triggered) {
            result[d.feature] = true
            triggered.add(d.id)
        }
    result.triggered = egg.egg_affix.filter((id) => triggered.has(id))
    result.probabilityAudit = structuredClone(row)
    return result
}
