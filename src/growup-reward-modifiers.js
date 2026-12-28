import policy from '../configs/growup-reward-modifier-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { growupCountModifier } from './growup-status-counts.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.sources?.[2] === 26 &&
        policy.sources?.[3] === 28 &&
        policy.stacking === 'add-basis-points' &&
        policy.rounding === 'floor-each-positive-attribute' &&
        policy.limit === 'current-system-maxAttr' &&
        policy.settlement === 'current-active-status-at-reward-execution',
    'Cultivation reward modifier policy is unavailable',
    ErrorCode.GameConfig,
)

export function growupAttributeReward(tables, g, systemId, source, base) {
    if (!Object.hasOwn(policy.sources, source) || base <= 0) return base
    const config = tables.get('game_events_cul').find((row) => row.Id === systemId)
    ensure(uint(base) && uint(config?.maxAttr), 'Cultivation reward amount is damaged', ErrorCode.GameConfig)
    const statuses = g.growup_status ?? []
    ensure(
        Array.isArray(statuses) && new Set(statuses.map((s) => s?.status_id)).size === statuses.length,
        'Cultivation reward statuses are damaged',
        ErrorCode.GameConfig,
    )
    let modifier = 10000n
    for (const status of statuses) {
        ensure(
            uint(status?.status_id) && status.status_id > 0 && uint(status.cur_duration_time),
            'Cultivation reward status is damaged',
            ErrorCode.GameConfig,
        )
        const definition = tables
            .get('game_events_cul_status')
            .find((s) => s.statusID === status.status_id && s.activityid === systemId)
        ensure(definition, 'Cultivation reward status configuration is missing', ErrorCode.GameConfig)
        for (const id of String(definition.effect ?? '')
            .split('|')
            .filter(Boolean)
            .map(Number)) {
            const effect = tables.get('game_events_cul_effect').find((row) => row.Id === id)
            ensure(effect, 'Cultivation reward status effect is missing', ErrorCode.GameConfig)
            const counted = source === 2 && [57, 58].includes(effect.type)
            if (effect.type !== policy.sources[source] && !counted) continue
            ensure(
                definition.charge === 0,
                'Charged cultivation reward modifiers are not implemented',
                ErrorCode.FunctionClosed,
            )
            if (status.cur_duration_time === 0) continue
            ensure(
                typeof effect.param === 'string' &&
                    /^\d+$/.test(effect.param) &&
                    Number.isSafeInteger(Number(effect.param)),
                'Cultivation reward modifier is malformed',
                ErrorCode.GameConfig,
            )
            modifier += BigInt(counted ? growupCountModifier(effect, status) : effect.param)
        }
    }
    const scaled = (BigInt(base) * modifier) / 10000n
    return Number(scaled > BigInt(config.maxAttr) ? BigInt(config.maxAttr) : scaled)
}

export function cultTrialAttributeChanges(tables, g, systemId, effectId) {
    const effect = tables.get('game_events_cul_effect').find((row) => row.Id === effectId),
        config = tables.get('game_events_cul').find((row) => row.Id === systemId),
        seen = new Set()
    ensure(
        effect?.type === 3 && uint(config?.maxAttr),
        'Cultivation trial reward effect unavailable',
        ErrorCode.GameConfig,
    )
    return String(effect.param)
        .split('|')
        .map((text) => {
            const [id, base, source, ...extra] = text.split('#').map(Number),
                attr = g.growup_train_attr.find((row) => row.attr_id === id)
            ensure(
                !extra.length && source === 3 && attr && uint(base) && uint(attr.attr_value) && !seen.has(id),
                'Cultivation trial attribute configuration unavailable',
                ErrorCode.GameConfig,
            )
            seen.add(id)
            const amount = growupAttributeReward(tables, g, systemId, source, base)
            return {
                attr_id: id,
                attr_value: Math.max(0, Math.min(config.maxAttr, attr.attr_value + amount) - attr.attr_value),
            }
        })
}
