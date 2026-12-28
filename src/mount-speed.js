import policy from '../configs/mount-satiety-policy.json' with { type: 'json' }
import { homeBuffRate } from './home-buffs.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const rule = policy.movement
const bands = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0

function speedBands(tables) {
    const rows = tables.get('common_pet_satiety')
    let result = bands.get(rows)
    if (result) return result
    ensure(
        rule.origin === 'LOCAL' &&
            rule.scope === 'active-owned-pet' &&
            rule.model === 'satiety-band-times-additive-technology' &&
            positive(rule.technologyBuff),
        'Invalid mount movement policy',
        ErrorCode.GameConfig,
    )
    result = rows
        .map(({ satiety, move_speed_sp, fast_move_speed_mp }) => {
            const [min, max] = String(satiety).split('#').map(Number)
            ensure(
                /^\d+#\d+$/.test(satiety) &&
                    Number.isSafeInteger(min) &&
                    Number.isSafeInteger(max) &&
                    min >= 0 &&
                    min <= max &&
                    max <= 10000 &&
                    positive(move_speed_sp) &&
                    positive(fast_move_speed_mp),
                'Invalid mount satiety band',
                ErrorCode.GameConfig,
            )
            return { min, max, walk: move_speed_sp, sprint: fast_move_speed_mp }
        })
        .sort((a, b) => a.min - b.min)
    ensure(
        result.at(-1)?.max === 10000 && result.every((row, i) => row.min === (i ? result[i - 1].max + 1 : 0)),
        'Incomplete mount satiety bands',
        ErrorCode.GameConfig,
    )
    bands.set(rows, result)
    return result
}

// Use the same integer balance as the client, including any snack just eaten.
export function mountSpeedBand(tables, configId, satiety) {
    if (!rule.enabled) return
    // satietyState.getPetMaxSatiety uses math.maxinteger for an absent
    // talent row. Any uint32 balance then falls in the lowest band.
    const capacity = tables.find('pet_home_talent', configId)?.satietyScore
    const ratio = positive(capacity) ? Math.min(10000, Math.floor(((satiety ?? 0) * 10000) / capacity)) : 0
    return speedBands(tables).find((row) => ratio <= row.max)
}

export function affectsMountSpeed(row) {
    return rule.enabled && String(row.buffId).split('|').includes(String(rule.technologyBuff))
}

// Both learned ranks add basis points. Keep the satiety and technology
// product in hundred-millionths until each unrounded speed is scaled.
export function mountSpeedRates(tables, state, pet) {
    if (!rule.enabled || pet.type !== 1 || pet.trial || pet.trail || pet.is_trial || pet.abyss || pet.conf_id) return
    const band = mountSpeedBand(tables, pet.config_id, pet.satiety_val)
    const technology = 10000 + homeBuffRate(tables, state, rule.technologyBuff)
    const walk = band.walk * technology,
        sprint = band.sprint * technology
    ensure(positive(walk) && positive(sprint), 'Invalid mount speed multipliers', ErrorCode.GameConfig)
    if (walk !== 100000000 || sprint !== 100000000) return { walk, sprint }
}
