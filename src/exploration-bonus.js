import policy from '../configs/pet-catch-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'

const models = new WeakMap()
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

// 1.1 states what an exploration level adds on its map. Unlocks 1 and 5 use
// the appearance odds of pet.petDailyRefreshProb, 7 is a catch coefficient.
// Each map keeps the running total of every level that adds something.
function model(tables) {
    let maps = models.get(tables)
    if (maps) return maps
    models.set(tables, (maps = new Map()))
    const rows = tables
        .get('explore_map_reward')
        .filter((row) => row.parameter && [1, 5, 7].includes(row.systemUnlock))
        .sort((a, b) => a.exploreLevel - b.exploreLevel)
    for (const { mapId, exploreLevel, systemUnlock, parameter } of rows) {
        if (!maps.has(mapId)) maps.set(mapId, [])
        const levels = maps.get(mapId),
            previous = levels.at(-1),
            next = { level: exploreLevel, catch: previous?.catch ?? 0, odds: new Map(previous?.odds) }
        if (systemUnlock === 7) next.catch += Number(parameter)
        else
            for (const pair of parameter.split('|')) {
                const [id, amount] = pair.split('#').map(Number)
                next.odds.set(id, (next.odds.get(id) ?? 0) + amount)
            }
        ensure(uint(next.catch) && [...next.odds].flat().every(uint), 'Invalid exploration bonus', ErrorCode.GameConfig)
        levels.push(next)
    }
    return maps
}

// LOCAL: the units follow the matching tables; the client never reads them.
export function explorationBonus(tables, state) {
    if (policy.explorationBonus !== 'table-parameter') return
    const map = state.world.map_id,
        levels = model(tables).get(map),
        level = levels && readDraftField(state, 'exploration')?.map_info?.find((entry) => entry.map_id === map)?.lv
    return level ? levels.findLast((entry) => entry.level <= level) : undefined
}
