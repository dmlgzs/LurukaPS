import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { worldCondition } from './handlers/world-objects.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
// PlayableModuleFactory .cctor0602a93f currently registers this model in both
// the Type and Produce dictionaries. Other table types are not sufficient.
const WUMI_ONE_TOUCH_DRAW = 34
const int32 = (text) => {
    const value = String(text ?? '').trim()
    if (!/^[+-]?\d+$/.test(value)) return null
    const number = Number(value)
    return Number.isInteger(number) && number >= -0x80000000 && number <= 0x7fffffff ? number : null
}
function interactionIds(value) {
    if (value === undefined || value === null || value === '') return []
    ensure(typeof value === 'string', 'World interaction list is malformed', ErrorCode.GameConfig)
    const result = value.split('|').map(int32)
    ensure(
        result.every((id) => id !== null && id >= 0),
        'World interaction ID is malformed',
        ErrorCode.GameConfig,
    )
    return result
}

// Static world-entity interaction sources only. This proves entry admission,
// not the runtime Transform used as the newly created unit's reset origin.
export function currentAutoRunPlayableSources(tables, world, state, playId) {
    ensure(uint(playId) && playId > 0, 'Invalid AutoRun playable ID', ErrorCode.ObjParamErr)
    const map = state.world?.map_id
    ensure(uint(map) && map > 0, 'Invalid AutoRun world context', ErrorCode.GameConfig)
    const playable = tables.find('playable', playId)
    ensure(playable, 'AutoRun playable configuration is unavailable', ErrorCode.PlayableNoConf)
    ensure(uint(playable.type), 'AutoRun playable type is malformed', ErrorCode.GameConfig)
    if (playable.type !== WUMI_ONE_TOUCH_DRAW) return Object.freeze([])
    const sources = []
    for (const row of world.get('worldmap_' + map)) {
        if (row.cityId !== map) continue
        let ops = interactionIds(row.interactOptions),
            rawParams = row.interactOverrideParams,
            spawner,
            from = 'worldmap'
        // WorldInteractEntityController06028333 uses spawner ops/params only
        // when the static-worldmap op list is empty, never per missing index.
        if (!ops.length) {
            spawner = tables.find('world_spawner', row.spawnerId)
            if (!spawner) continue
            ops = interactionIds(spawner.interactOps)
            rawParams = spawner.interactParams
            from = 'world_spawner'
        }
        if (!ops.some((id) => tables.find('world_interact', id)?.interactAction === 111)) continue
        ensure(
            rawParams === undefined || rawParams === null || typeof rawParams === 'string',
            'AutoRun interaction parameters are malformed',
            ErrorCode.GameConfig,
        )
        const tuples = String(rawParams ?? '')
            .split('|')
            .map((part) => part.split('#'))
        for (const [index, opId] of ops.entries()) {
            const action = tables.find('world_interact', opId)
            if (action?.interactAction !== 111) continue
            // For built-in actions (<10000), a tuple with two or more fields
            // uses field1; otherwise field0. Preserve empty fields and index.
            const tuple = tuples[index] ?? [],
                parameter = tuple[action.interactAction < 10000 && tuple.length > 1 ? 1 : 0]
            if (int32(parameter) !== playId) continue
            ensure(
                !action.interactCond && !action.showcondition,
                'Conditional AutoRun admission is not implemented',
                ErrorCode.FunctionClosed,
            )
            spawner ??= tables.find('world_spawner', row.spawnerId)
            ensure(spawner, 'AutoRun source spawner is unavailable', ErrorCode.SpawnerConfIsNull)
            if (
                !worldCondition(row.appearCond, state, tables) ||
                (row.disappearCond && worldCondition(row.disappearCond, state, tables)) ||
                state.worldObjects?.[`${map}:${row.id}`]?.active === false
            )
                continue
            ensure(uint(row.id) && row.id > 0, 'AutoRun world source is malformed', ErrorCode.GameConfig)
            sources.push(
                Object.freeze({
                    map_id: map,
                    object_id: row.id,
                    spawner_id: row.spawnerId,
                    interact_id: opId,
                    playable_id: playId,
                    interaction_source: from,
                }),
            )
        }
    }
    return Object.freeze(sources)
}
