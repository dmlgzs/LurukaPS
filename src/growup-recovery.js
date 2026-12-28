import fs from 'node:fs'
import { growupStaminaLimit } from './growup-definition-index.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const policy = JSON.parse(fs.readFileSync(new URL('../configs/growup-recovery-policy.json', import.meta.url), 'utf8'))
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

// LOCAL recovery policy explicitly selected by the user. The current client
// receives the result; type27 and its basis-point values come from the tables.
export function recoverGrowupStamina(tables, g, id, base) {
    ensure(
        policy.version === 1 &&
            typeof policy.enabled === 'boolean' &&
            policy.stacking === 'additive' &&
            policy.rounding === 'floor',
        'Invalid cultivation recovery policy',
        ErrorCode.GameConfig,
    )
    const config = tables.get('game_events_cul').find((row) => row.Id === id),
        stamina = g.growup_stamina?.stamina
    ensure(
        config && uint(config.maxStamina) && config.maxStamina > 0 && uint(stamina) && uint(base),
        'Invalid cultivation recovery values',
        ErrorCode.GameConfig,
    )
    let modifier = 10000
    if (policy.enabled && base > 0) {
        const statuses = g.growup_status ?? []
        ensure(
            Array.isArray(statuses) &&
                statuses.every((row) => uint(row?.status_id) && row.status_id > 0 && uint(row.cur_duration_time)) &&
                new Set(statuses.map((row) => row.status_id)).size === statuses.length,
            'Cultivation recovery status list is damaged',
            ErrorCode.GameConfig,
        )
        for (const status of statuses) {
            if (status.cur_duration_time === 0) continue
            const source = tables
                .get('game_events_cul_status')
                .find((row) => row.statusID === status.status_id && row.activityid === id)
            ensure(source, 'Cultivation recovery status configuration is missing', ErrorCode.GameConfig)
            for (const text of String(source.effect ?? '')
                .split('|')
                .filter(Boolean)) {
                const effect = tables.get('game_events_cul_effect').find((row) => row.Id === Number(text))
                ensure(effect, 'Cultivation recovery effect configuration is missing', ErrorCode.GameConfig)
                if (effect.type !== 27) continue
                const rate = Number(effect.param)
                ensure(
                    typeof effect.param === 'string' && /^-?\d+$/.test(effect.param) && Number.isSafeInteger(rate),
                    'Cultivation recovery modifier is malformed',
                    ErrorCode.GameConfig,
                )
                modifier += rate
                ensure(Number.isSafeInteger(modifier), 'Cultivation recovery modifier overflow', ErrorCode.GameConfig)
            }
        }
    }
    const maximum = growupStaminaLimit(tables, g, id)
    const recovered = (BigInt(base) * BigInt(Math.max(0, modifier))) / 10000n,
        final = BigInt(stamina) + recovered
    g.growup_stamina.stamina = Number(final > BigInt(maximum) ? BigInt(maximum) : final)
}
