import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const caches = new WeakMap(),
    positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff,
    tokens = (value) =>
        String(value ?? '')
            .split('|')
            .filter(Boolean),
    valid = (value, text) => ensure(value, text, ErrorCode.GameConfig)

function rules(value) {
    return tokens(value).map((raw) => {
        const parts = raw.split('#').map(Number)
        valid(parts.length === 2 && parts.every(positive), 'Invalid reborn door difficulty reference')
        return parts
    })
}
function pool(tables, actionId) {
    const action = tables.find('world_reborn_action', actionId)
    valid(action, 'Reborn door action is missing')
    return tokens(action.actionList).map((raw) => {
        const values = raw.split('#').map(Number)
        valid(
            values.length >= 2 &&
                values.length <= 3 &&
                Number.isSafeInteger(values[0]) &&
                values[0] >= 0 &&
                positive(values[1]) &&
                (values[2] === undefined || (Number.isSafeInteger(values[2]) && values[2] >= 0)),
            'Reborn candidate tuple is malformed',
        )
        const [weight, spawnerId, referenceId] = values,
            spawner = tables.find('world_spawner', spawnerId)
        return { weight, spawnerId, referenceId, spawner }
    })
}
function pointFor(tables, row) {
    const routes = tokens(row.interactOverrideParams)
        .map((raw) => {
            const [kind, id, ...extra] = raw.split('#').map(Number)
            return !extra.length && kind === 10 && positive(id) ? tables.find('world_borthpos', id) : null
        })
        .filter(Boolean)
    const actions = tokens(row.interactOptions).map((id) => tables.find('world_interact', Number(id)))
    valid(
        routes.length === 1 && actions.some((action) => action?.interactAction === 10),
        'Door transfer route is ambiguous',
    )
    return routes[0]
}
export function rebornDoorCatalogue(tables) {
    if (caches.has(tables)) return caches.get(tables)
    const positions = tables.get('world_reborn_pos'),
        portals = new Map(),
        groups = new Map(),
        entryPoints = new Map(),
        scenes = new Map()
    for (const position of positions) {
        const byDifficulty = rules(position.worldDiffRule)
        for (const [difficulty, actionId] of byDifficulty)
            for (const candidate of pool(tables, actionId)) {
                if (candidate.spawner?.objectType !== 600) continue
                valid(candidate.weight > 0 && positive(candidate.referenceId), 'Reborn portal tuple is incomplete')
                const row = tables.find('worldmap_' + position.sceneId, candidate.referenceId),
                    spawner = row && tables.find('world_spawner', row.spawnerId),
                    group = tables.find('world_reborn_group', position.groupId)
                valid(
                    row?.cityId === position.sceneId && spawner?.objectType === 601 && group,
                    'Door portal reference is invalid',
                )
                ensure(
                    group.type === 3 && group.useNonRepeat === 1,
                    'Unsupported reborn portal group model',
                    ErrorCode.FunctionClosed,
                )
                const key = `${row.cityId}:${row.id}`
                if (portals.has(key)) {
                    portals.get(key).difficulties.add(difficulty)
                    continue
                }
                const entry = pointFor(tables, row),
                    city = tables.find('world_city', entry.cityId),
                    exits = tables
                        .get('worldmap_' + entry.cityId)
                        .filter((item) => tokens(item.interactOverrideParams).some((value) => value.startsWith('10#'))),
                    targets = positions.filter((item) => item.sceneId === entry.cityId)
                valid(
                    city?.type === 1 && city.isBigWorld === 1 && exits.length === 1 && targets.length === 1,
                    'Door destination model is incomplete',
                )
                const exit = pointFor(tables, exits[0]),
                    target = targets[0],
                    enemyPools = new Map()
                valid(exit.cityId === row.cityId, 'Door return point does not lead to its parent map')
                for (const [level, enemyAction] of rules(target.worldDiffRule)) {
                    const candidates = pool(tables, enemyAction).map((item) => {
                        const definition = tables.find('world_enemy_group', item.referenceId),
                            packIds = tokens(definition?.enemyList).map(Number)
                        valid(
                            item.spawner?.objectType === 53 &&
                                item.weight > 0 &&
                                definition &&
                                packIds.length > 0 &&
                                packIds.length <= 24 &&
                                packIds.every((id) => positive(id) && tables.find('enemy_pack', id)),
                            'Door enemy-group reference is invalid',
                        )
                        return { weight: item.weight, spawnerId: item.spawnerId, groupId: definition.id, packIds }
                    })
                    valid(candidates.length > 0, 'Door enemy pool is empty')
                    enemyPools.set(level, candidates)
                }
                const childGroup = tables.find('world_reborn_group', target.groupId)
                ensure(
                    childGroup?.type === 3 && childGroup.rebornQuantity === 1,
                    'Unsupported reborn door enemy quantity',
                    ErrorCode.FunctionClosed,
                )
                const portal = {
                    key,
                    row,
                    spawner,
                    group,
                    position,
                    entry,
                    exit,
                    exitObject: exits[0],
                    target,
                    enemyPools,
                    difficulties: new Set([difficulty]),
                }
                valid(
                    !entryPoints.has(entry.id) && !scenes.has(entry.cityId),
                    'Reborn door destination is shared ambiguously',
                )
                portals.set(key, portal)
                entryPoints.set(entry.id, portal)
                scenes.set(entry.cityId, portal)
                if (!groups.has(group.id)) groups.set(group.id, { row: group, portals: [] })
                groups.get(group.id).portals.push(portal)
            }
    }
    for (const group of groups.values())
        valid(
            positive(group.row.rebornQuantity) && group.row.rebornQuantity <= group.portals.length,
            'Invalid reborn portal quantity',
        )
    const model = { portals, groups, entryPoints, scenes }
    caches.set(tables, model)
    return model
}
