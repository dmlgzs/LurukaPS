// An enemy spawned for a mass appearance has no row in any worldmap table.
export function massKiboRow(record, map) {
    const dynamic = record?.expand_data?.dynamic_obj
    if (!record?.claims?.massKibo || dynamic?.source_type !== 2) return null
    return {
        id: record.obj_id,
        cityId: map,
        spawnerId: dynamic.spawner_id,
        expandId: dynamic.expand_id,
        worldAreaIds: '',
    }
}
