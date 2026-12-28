import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { u64 } from './combat-state.js'
import { enemyDefinition } from './enemy-state.js'

const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
const indices = new WeakMap()
function previousPresentation(state, id) {
    for (const [map, actors] of Object.entries(state.combatEnemyPresentations ?? {})) {
        const record = actors?.[id]
        if (record === undefined) continue
        ensure(
            record && positive(Number(map)) && positive(record.runtimeEpoch) && positive(record.pack_id),
            'Monster presentation receipt is malformed',
            ErrorCode.GameConfig,
        )
        if (
            Number(map) !== state.world.map_id ||
            (state.combat?.map_id === state.world.map_id && record.runtimeEpoch < state.combat.runtimeEpoch)
        )
            return true
    }
    const presence = state.worldObjectAoi,
        receipt = presence?.agents?.[id]
    if (!receipt || receipt.active !== false || !/^enemy:[1-9]\d*:[1-9]\d*$/.test(receipt.source_key ?? ''))
        return false
    ensure(
        presence.version === 1 &&
            /^[a-f0-9]{64}$/.test(presence.connection_hash ?? '') &&
            positive(presence.scene?.map_id) &&
            positive(presence.scene?.runtime_epoch),
        'Retired monster presence scope is malformed',
        ErrorCode.GameConfig,
    )
    // A released, actually admitted lease is enough for a cleanup-only no-op.
    // cleanup-without-admission is deliberately not an admission receipt.
    return true
}

// Current10737 carries a GUID and scene-state value, with no world map,
// generation or timestamp. Resolve present actors first. Retired receipts only
// authorize discarding telemetry; they never authorize HP, birth or rewards.
export function monsterSceneChangeUpdates(tables, state, request) {
    const infos = request.infos ?? []
    ensure(Array.isArray(infos) && infos.length <= 256, 'Invalid monster scene batch', ErrorCode.InvalidArgument)
    if (!infos.length) return []
    const rows = tables.get(`worldmap_${state.world.map_id}`)
    let objects = indices.get(rows)
    if (!objects) indices.set(rows, (objects = new Map(rows.map((row) => [row.id, row]))))
    const playable = new Set(
        Object.entries(state.playableEnemies ?? {})
            .filter(([key]) => key.startsWith(`${state.world.map_id}:`))
            .flatMap(([, entry]) => entry.entities.map((entity) => entity.uuid)),
    )
    const eventTargets = new Set()
    for (const [key, event] of Object.entries(state.worldEvents ?? {})) {
        if (!key.startsWith(`${state.world.map_id}:`) || event.expired) continue
        const row = tables.find('world_event', event.cfg_id)
        for (const value of String(row?.targetParamList ?? '').split('|')) {
            const id = Number(value.split('#')[0])
            if (positive(id)) eventTargets.add(id)
        }
    }
    const updates = []
    for (const info of infos) {
        ensure(info && typeof info === 'object', 'Invalid monster scene entry', ErrorCode.InvalidArgument)
        const id = u64(info.tar_id),
            value = BigInt(id),
            kind = Number(value >> 56n),
            objectId = Number(value & 0xffffffffn),
            scene = info.scene ?? 0,
            row = objects.get(objectId),
            spawner = row && tables.find('world_spawner', row.spawnerId)
        ensure([0, 1, 2, 3].includes(scene), 'Invalid monster scene', ErrorCode.InvalidArgument)
        const current =
            (kind === 3 &&
                (spawner?.objectType === 50 ||
                    // Random habitats use the same EnemyGroupUnit scene
                    // reports, but only an actually declared selected roster
                    // can identify their current pack and member slot. World
                    // display capacity is separate from the battle roster.
                    (spawner?.objectType === 51 && !!enemyDefinition(tables, state, id)) ||
                    eventTargets.has(objectId))) ||
            (kind === 7 && playable.has(id)) ||
            (kind === 4 && !!enemyDefinition(tables, state, id))
        if (current) updates.push({ id, scene })
        else if (![3, 4, 7].includes(kind) || !previousPresentation(state, id))
            ensure(false, 'Unknown scene monster', ErrorCode.InvalidArgument)
    }
    return updates
}
