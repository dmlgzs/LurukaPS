import policy from '../configs/hatch-guarantee-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.supportedType === 3 &&
        policy.supportedCount === 6 &&
        policy.supportedGuarantee === 1 &&
        policy.counterScope === 'guarantee-rule' &&
        policy.countAt === 'successful-claim' &&
        policy.resetOn === 'configured-target-species' &&
        policy.ordering === 'claim-order' &&
        policy.history === 'no-backfill',
    'Invalid local hatch guarantee policy',
    ErrorCode.GameConfig,
)

// Current egg_guarantee is indexed by guaranteeId, not id. Other guarantee
// models stay unavailable; retaining an egg_poolitem row alone is insufficient.
export function hatchGuaranteeRule(tables, data) {
    const raw = String(data.pools.guaranteegrouprule || '')
    if (!raw) return null
    const ids = raw.split('|').map(Number)
    ensure(
        ids.length === 1 && uint(ids[0]) && ids[0] > 0,
        'This hatch guarantee combination is not implemented',
        ErrorCode.FunctionClosed,
    )
    const matches = tables.get('egg_guarantee').filter((row) => row.guaranteeId === ids[0])
    ensure(matches.length === 1, 'Hatch guarantee configuration is unavailable', ErrorCode.GameConfig)
    const row = matches[0]
    ensure(
        row.guaranteeType === policy.supportedType &&
            row.guaranteeCount === policy.supportedCount &&
            row.guarantee === policy.supportedGuarantee &&
            row.isRepeatable === 1,
        'This hatch guarantee model is not implemented',
        ErrorCode.FunctionClosed,
    )
    const allowed = new Set(data.groups.flatMap((group) => group.candidates.map((candidate) => candidate.id)))
    const targets = String(data.pools.guaranteegroup4 || '')
        .split('|')
        .map((token) => {
            const [id, weight, ...rest] = token.split('#').map(Number)
            ensure(
                !rest.length && uint(id) && id > 0 && Number.isSafeInteger(weight) && weight > 0,
                'Invalid hatch guarantee target',
                ErrorCode.GameConfig,
            )
            ensure(
                allowed.has(id),
                'Hatch guarantee target is outside the effective species pool',
                ErrorCode.FunctionClosed,
            )
            return { id, weight }
        })
    const total = targets.reduce((sum, target) => sum + target.weight, 0)
    ensure(
        new Set(targets.map((target) => target.id)).size === targets.length &&
            Number.isSafeInteger(total) &&
            total > 0 &&
            total < 2 ** 48,
        'Invalid hatch guarantee target weights',
        ErrorCode.GameConfig,
    )
    return { id: row.guaranteeId, limit: row.guaranteeCount, targets, total, allowed }
}

function ledger(state) {
    const saved = state.hatchGuarantees
    ensure(
        saved === undefined || (object(saved) && saved.version === 1 && object(saved.rules)),
        'Invalid saved hatch guarantee ledger',
        ErrorCode.GameConfig,
    )
    // Inventory, old hatch receipts and queued work do not establish misses.
    return saved ?? { version: 1, rules: {} }
}
export function hatchMisses(state, rule) {
    const value = ledger(state).rules[rule.id]
    ensure(
        value === undefined || (object(value) && uint(value.misses) && value.misses < rule.limit),
        'Invalid saved hatch guarantee counter',
        ErrorCode.GameConfig,
    )
    return value?.misses ?? 0
}
export function planHatchGuarantee(state, rule, basePetId, rng) {
    if (!rule) return null
    ensure(rule.allowed.has(basePetId), 'Saved hatch species is outside the current pool', ErrorCode.GameConfig)
    const before = hatchMisses(state, rule),
        forced = before === rule.limit - 1
    let petId = basePetId
    if (forced) {
        let draw = rng(rule.total)
        ensure(
            Number.isSafeInteger(draw) && draw >= 0 && draw < rule.total,
            'Invalid guarantee random draw',
            ErrorCode.GameConfig,
        )
        for (const target of rule.targets) {
            if (draw < target.weight) {
                petId = target.id
                break
            }
            draw -= target.weight
        }
    }
    return {
        rule_id: rule.id,
        limit: rule.limit,
        base_pet_id: basePetId,
        pet_id: petId,
        forced,
        misses_before: before,
        misses_after: rule.targets.some((target) => target.id === petId) ? 0 : before + 1,
    }
}
export function recordHatchGuarantee(state, plan) {
    if (!plan) return
    const saved = ledger(state)
    ensure(
        (saved.rules[plan.rule_id]?.misses ?? 0) === plan.misses_before,
        'Hatch guarantee claim order changed',
        ErrorCode.GameConfig,
    )
    state.hatchGuarantees = { version: 1, rules: { ...saved.rules, [plan.rule_id]: { misses: plan.misses_after } } }
}
