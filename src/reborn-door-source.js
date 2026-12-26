import { rebornDoorCatalogue } from './reborn-door-catalogue.js'
import { readDraftField } from './dirty-rows.js'
import { worldView } from './world-object-draft.js'

// Read-only registration proof. Incoming IDs alone never establish a source.
export function rebornDoorEnemySource(tables, state, objectId) {
    const ledger = readDraftField(state, 'rebornDoors'),
        identity = ledger?.active,
        door = identity && ledger.cycles?.[identity.cycle]?.doors?.[identity.portalKey]
    if (
        !door ||
        ledger.ownerId !== readDraftField(state.player, 'basic_info').id ||
        identity.objectId !== objectId ||
        door.objectId !== objectId
    )
        return null
    const portal = rebornDoorCatalogue(tables).portals.get(identity.portalKey)
    if (!portal || portal.entry.cityId !== state.world.map_id) return null
    const record = worldView(state)?.[`${state.world.map_id}:${objectId}`],
        source = record?.claims?.rebornDoor,
        dynamic = record?.expand_data?.dynamic_obj,
        candidate = portal.enemyPools
            .get(door.worldLevel)
            ?.find((row) => row.groupId === door.groupId && row.spawnerId === door.spawnerId)
    if (
        !candidate ||
        source?.ownerId !== ledger.ownerId ||
        source?.cycle !== identity.cycle ||
        source?.portalKey !== identity.portalKey ||
        source?.role !== 'enemy' ||
        dynamic?.spawner_id !== candidate.spawnerId ||
        dynamic?.expand_id !== candidate.groupId ||
        dynamic?.source_type !== 3 ||
        candidate.packIds.length !== door.packIds.length ||
        candidate.packIds.some((id, index) => id !== door.packIds[index])
    )
        return null
    return {
        portal,
        door,
        record,
        row: {
            id: objectId,
            cityId: state.world.map_id,
            spawnerId: door.spawnerId,
            expandId: door.groupId,
            worldAreaIds: '',
        },
        worldLevel: door.worldLevel,
    }
}

export function isRebornDoorActivation(tables, state, row, record) {
    if (!tables || tables.find('world_spawner', row.spawnerId)?.objectType !== 601) return false
    const source = record?.claims?.rebornDoor,
        ledger = readDraftField(state, 'rebornDoors'),
        key = `${row.cityId}:${row.id}`,
        door = source && ledger?.cycles?.[source.cycle]?.doors?.[key]
    if (!source || !ledger) return false
    return !!(
        source?.role === 'portal' &&
        ledger.ownerId === state.player.basic_info.id &&
        source.ownerId === ledger.ownerId &&
        source.portalKey === key &&
        door &&
        !['defeated', 'captured'].includes(door.status) &&
        (source.cycle === ledger.current || (ledger.active?.cycle === source.cycle && ledger.active.portalKey === key))
    )
}
