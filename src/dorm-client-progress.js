import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { activeDormVisit, ownedDormHero, dormSceneConfig } from './home-dorm.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    positive = (value) => uint(value) && value > 0,
    object = (value) => !!value && typeof value === 'object' && !Array.isArray(value),
    names = new Map([
        [15075, 'StockingInteraction'],
        [15076, 'Sleepwear'],
        [15077, 'SleepwearInteraction'],
    ]),
    actions = new Map([
        [1, 15075],
        [2, 15076],
        [3, 15077],
    ]),
    warned = new Set()
function diagnose(reason, playerId) {
    const key = reason + ':' + playerId
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    try {
        console.warn(
            '[dorm-client-progress] ' + JSON.stringify({ reason, playerId, action: 'preserve-optional-history' }),
        )
    } catch {
        /* Optional statistics must not block the local UI interaction. */
    }
}
function condition(tables, key) {
    const row = tables.find('common_condition', key)
    return names.has(key) && row?.name === names.get(key) && [0, 1].includes(row.type)
}
function progress(state) {
    const saved = state.dormClientProgress,
        playerId = state.player?.basic_info?.id
    if (
        !positive(playerId) ||
        (saved !== undefined &&
            (!object(saved) ||
                saved.version !== 1 ||
                saved.playerId !== playerId ||
                !object(saved.byHero) ||
                !Object.entries(saved.byHero).every(
                    ([id, row]) =>
                        /^[1-9]\d*$/.test(id) &&
                        positive(Number(id)) &&
                        object(row) &&
                        [row.stockings, row.entries, row.interactions].every(uint),
                )))
    ) {
        diagnose('unverifiable-dorm-client-history', playerId)
        return null
    }
    return saved ?? { version: 1, playerId, byHero: {} }
}
export function dormClientRule(tables, tokens) {
    if (!Array.isArray(tokens) || !tokens.every(uint) || !condition(tables, tokens[0])) return false
    if (tokens[0] === 15075) return tokens.length === 2 && positive(tokens[1])
    if (tokens[0] === 15076) return tokens.length === 1
    return (
        tokens.length === 3 &&
        positive(tokens[2]) &&
        (tokens[1] === 0 ||
            (tables.find('hero', tokens[1]) &&
                tables.get('home_dorm_scene').some((row) => row.heroId === tokens[1] && row.canEnterDorm === 1)))
    )
}
export function dormClientValue(tables, state, tokens) {
    if (!dormClientRule(tables, tokens)) return null
    const saved = progress(state)
    if (!saved) return null
    const field = tokens[0] === 15075 ? 'stockings' : tokens[0] === 15076 ? 'entries' : 'interactions',
        rows =
            tokens[0] === 15077 && tokens[1] ? [saved.byHero[tokens[1]]].filter(Boolean) : Object.values(saved.byHero),
        count = rows.reduce((sum, row) => Math.min(0xffffffff, sum + row[field]), 0)
    return tokens[0] === 15076 ? Math.min(1, count) : count
}
export function recordDormClientBehaviour(c, request) {
    if (!names.has(request.key)) return false
    // The current table moved these counters to6218. Old queued9904 reports
    // must not double count alongside the new producer.
    if (c.tables.find('common_condition', request.key)?.type !== 1) return false
    ensure(condition(c.tables, request.key), 'Dorm client condition configuration is unavailable', ErrorCode.GameConfig)
    const args = request.args
    ensure(
        Array.isArray(args) &&
            (request.key === 15077
                ? args.length === 2 && positive(args[0]) && args[1] === 1
                : args.length === 1 && args[0] === 1),
        'Dorm report does not match its current one-occurrence producer',
        ErrorCode.InvalidArgument,
    )
    const visit = activeDormVisit(c.tables, c.state)
    ensure(visit, 'Dorm report has no admitted current dorm visit', ErrorCode.InvalidArgument)
    const actor = ownedDormHero(c.tables, c.state, visit.hero_id)
    dormSceneConfig(c.tables, actor)
    ensure(
        request.key !== 15077 || args[0] === actor.conf_id,
        'Dorm report role differs from the current resident',
        ErrorCode.InvalidArgument,
    )
    return recordOccurrence(c, actor, request.key)
}

function recordOccurrence(c, actor, key) {
    const saved = progress(c.state)
    if (!saved) return true
    const old = saved.byHero[actor.conf_id] ?? { stockings: 0, entries: 0, interactions: 0 },
        field = key === 15075 ? 'stockings' : key === 15076 ? 'entries' : 'interactions'
    // Current native callbacks report one declared occurrence, not a bulk
    // counter. Transport replay protection handles same-session retries; there
    // is no event ID with which to identify cross-connection late replays.
    markAchievementSource(c.state, 'dorm')
    c.state.dormClientProgress = {
        ...saved,
        byHero: { ...saved.byHero, [actor.conf_id]: { ...old, [field]: Math.min(0xffffffff, old[field] + 1) } },
    }
    return true
}

export function recordHomeDormInteract(c, request) {
    const key = actions.get(request.action)
    ensure(key && positive(request.dorm_id), 'Invalid dorm interaction action or identity', ErrorCode.ReqParamsError)
    ensure(
        condition(c.tables, key) && c.tables.find('common_condition', key).type === 0,
        'Dorm interaction condition configuration is unavailable',
        ErrorCode.GameConfig,
    )
    const visit = activeDormVisit(c.tables, c.state)
    ensure(visit, 'Dorm interaction has no admitted current visit', ErrorCode.InvalidArgument)
    const actor = ownedDormHero(c.tables, c.state, visit.hero_id),
        item = c.tables.find('home_dorm_item', request.dorm_id)
    dormSceneConfig(c.tables, actor)
    // AchievementStore0601b6f2 maps the resident role through GetIdByRoleId.
    // This is a catalogue identity,not proof that its paid style is equipped.
    ensure(item?.heroId === actor.conf_id, 'Dorm interaction belongs to another resident', ErrorCode.InvalidArgument)
    ensure(
        request.action !== 1 || item.canRemoveStockings === 1,
        'Resident does not support stocking interactions',
        ErrorCode.InvalidArgument,
    )
    recordOccurrence(c, actor, key)
}
