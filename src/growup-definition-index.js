import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
const caches = new WeakMap()
export function growupDefinitions(tables) {
    let value = caches.get(tables)
    if (!value) {
        value = {
            effects: new Map(tables.get('game_events_cul_effect').map((row) => [row.Id, row])),
            starts: new Map(
                tables
                    .get('game_events_cul_starting')
                    .map((row) => [`${row.systemId}:${row.startingId}:${row.difficult}`, row]),
            ),
            values: tables.get('game_events_cul_value'),
            credits: new Set(tables.get('game_events_cul_credit').map((row) => row.eventsid)),
        }
        caches.set(tables, value)
    }
    return value
}
export function growupStarting(tables, system, starting, difficulty = 0) {
    return growupDefinitions(tables).starts.get(`${system}:${starting}:${difficulty}`)
}
export function growupActiveEffects(tables, g, systemId) {
    const definitions = growupDefinitions(tables),
        out = []
    for (const status of g.growup_status ?? []) {
        const row = tables
            .get('game_events_cul_status')
            .find((entry) => entry.statusID === status.status_id && entry.activityid === systemId)
        ensure(row, 'Cultivation active status definition is unavailable', ErrorCode.GameConfig)
        if (row.charge ? status.cur_enable_time >= row.charge : status.cur_duration_time <= 0) continue
        for (const id of String(row.effect || '')
            .split('|')
            .filter(Boolean)
            .map(Number)) {
            const effect = definitions.effects.get(id)
            ensure(effect, 'Cultivation active status effect is unavailable', ErrorCode.GameConfig)
            out.push({ effect, status })
        }
    }
    return out
}
export function growupStaminaLimit(tables, g, systemId) {
    return (
        (g.growup_stamina?.max_stamina > 0
            ? g.growup_stamina.max_stamina
            : tables.get('game_events_cul').find((row) => row.Id === systemId).maxStamina) + (g.max_stamina_add ?? 0)
    )
}
export function growupTrialAvailable(g, trial) {
    return (
        ((trial.phase === 3 && trial.staring === '') ||
            String(trial.staring).split('|').map(Number).includes(g.cur_starting_id)) &&
        trial.difficult === (g.cur_starting_difficult_lv ?? 0)
    )
}
