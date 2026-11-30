import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { currentAbyssEntranceTransferPoint } from '../src/world-point-access.js'
import { ErrorCode } from '../src/error-codes.js'
import { ensureHome } from '../src/home.js'

const config = configuration(),
    tables = new Tables(config.tables),
    mark = tables.get('world_filter_mark').find((row) => row.markType === 201),
    point = tables.find('world_borthpos', mark.posId),
    unlockTask = Number(tables.find('system_unlock', 1700).unlockCondi.split('#')[1])

test('current9132 admits the configured abyss entrance only after system unlock, preserves assets and rolls back map codec failure', () => {
    const protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        systems = new SystemUnlocks(tables)
    let sequence = 1
    const call = (name, request) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, request) })
    }
    try {
        call('EnterGame', { open_id: 'abyss-entrance-transfer-current' })
        store.transact(session.id, 0, (state) => {
            // Normal-account leaf checkpoint, not a replay or earned completion.
            // Isolate automatic story entry while leaving the abyss task locked.
            state.tasks = []
            state.taskRecords = tables
                .get('task')
                .filter((row) => row.id !== unlockTask)
                .map((row) => ({ task_id: row.id, count: 1 }))
            Object.assign(state.world, tables.position(point))
            state.world.pos.x += 1000
            state.world.points = []
            delete state.world.unlockAllMaps
            // Bring unrelated task-derived home metadata to the same checkpoint
            // before comparing the complete player record across teleportation.
            ensureHome(tables, state)
            systems.prepare(state)
        })
        const locked = store.load(session.id)
        assert(!locked.state.systemUnlockProgress.unlocked.includes(1700))
        assert.throws(
            () => call('WorldPoint', { point_id: point.id }),
            (error) => error.code === ErrorCode.AbyssSysLock,
        )
        assert.deepEqual(store.load(session.id), locked)
        store.transact(session.id, 0, (state) => {
            state.taskRecords.push({ task_id: unlockTask, count: 1 })
            systems.prepare(state)
        })
        const before = store.load(session.id),
            encode = protocol.encode.bind(protocol),
            mapSchema = protocol.byName.get('CSProtoWorldMapSync').rsp
        assert(before.state.systemUnlockProgress.unlocked.includes(1700))
        const foreign = tables
            .get('world_borthpos')
            .find((row) => row.cityId !== point.cityId && row.type === 2 && row.lockPoint === 0)
        assert.equal(currentAbyssEntranceTransferPoint(tables, before.state, foreign), null)
        assert.throws(
            () => call('WorldPoint', { point_id: 10001 }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(store.load(session.id), before, 'an unrelated unowned point stays unavailable')
        try {
            protocol.encode = (type, data) => {
                if (type === mapSchema) throw Error('abyss entrance map codec')
                return encode(type, data)
            }
            assert.throws(() => call('WorldPoint', { point_id: point.id }), /abyss entrance map codec/)
            assert.deepEqual(store.load(session.id), before)
        } finally {
            protocol.encode = encode
        }
        const packets = call('WorldPoint', { point_id: point.id, client_trans_data: 2 }),
            after = store.load(session.id).state,
            mapPacket = packets.find((packet) => packet.id === protocol.byName.get('CSProtoWorldMapSync').id)
        assert(packets.some((packet) => packet.id === protocol.byName.get('CSProtoWorldPoint').id && packet.seq > 0))
        assert.equal(protocol.decode(mapSchema, mapPacket.payload).cmd, 19)
        assert.equal(protocol.decode(mapSchema, mapPacket.payload).client_trans_data, 2)
        assert.equal(after.world.map_id, point.cityId)
        assert.equal(after.world.point_id, point.id)
        assert.deepEqual(after.world.pos, tables.position(point).pos)
        assert.deepEqual(after.world.points, [])
        assert.equal(after.worldPointRewardRevision, before.state.worldPointRewardRevision)
        assert.equal(after.world.unlockAllMaps, undefined)
        assert.deepEqual(after.player, before.state.player)
        assert.deepEqual(after.taskRecords, before.state.taskRecords)
        assert.deepEqual(after.tasks, before.state.tasks)
        assert.deepEqual(after.systemUnlockProgress, before.state.systemUnlockProgress)
        assert.deepEqual(after.abyss, before.state.abyss)
        assert.equal(after.abyssRun, undefined)
    } finally {
        store.close()
    }
})

test('current abyss entrance rejects a broken reciprocal marker binding without mutating the caller state', () => {
    const fake = Object.create(tables),
        objects = structuredClone(tables.get('worldmap_' + mark.worldId)),
        state = { world: { map_id: mark.worldId, points: [] } },
        before = structuredClone(state)
    objects.find((row) => row.id === mark.worldmapId).filterMark = 0
    fake.get = (name) => (name === 'worldmap_' + mark.worldId ? objects : tables.get(name))
    assert.throws(
        () => currentAbyssEntranceTransferPoint(fake, state, point),
        (error) => error.code === ErrorCode.GameConfig && /binding differs/.test(error.message),
    )
    assert.deepEqual(state, before)
})
