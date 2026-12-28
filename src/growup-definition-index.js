import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
const caches = new WeakMap()
const statusIndexes = new WeakMap()
const effectIndexes = new WeakMap()

export function growupStatus(tables, statusId, systemId) {
    let rows = statusIndexes.get(tables)
    if (!rows) {
        rows = new Map(tables.get('game_events_cul_status').map((row) => [row.statusID, row]))
        statusIndexes.set(tables, rows)
    }
    const row = rows.get(statusId)
    return systemId === undefined || row?.activityid === systemId ? row : undefined
}
export function growupEffects(tables) {
    let rows = effectIndexes.get(tables)
    if (!rows) {
        rows = new Map(tables.get('game_events_cul_effect').map((row) => [row.Id, row]))
        effectIndexes.set(tables, rows)
    }
    return rows
}
const levelIndexes = new WeakMap()
export function assistantLevels(tables, assistantId) {
    let map = levelIndexes.get(tables)
    if (!map) {
        map = new Map()
        for (const row of tables.get('game_events_cul_assistlevel')) {
            if (!map.has(row.assisId)) map.set(row.assisId, [])
            map.get(row.assisId).push(row)
        }
        for (const rows of map.values()) rows.sort((a, b) => a.bondLevel - b.bondLevel)
        levelIndexes.set(tables, map)
    }
    return map.get(assistantId) ?? []
}
export function growupDefinitions(tables) {
    let value = caches.get(tables)
    if (!value) {
        value = {
            effects: growupEffects(tables),
            assistants: new Map(tables.get('game_events_cul_assist').map((row) => [row.assistId, row])),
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
        const row = growupStatus(tables, status.status_id, systemId)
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
