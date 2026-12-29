import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'

test('current active transform movement updates the player ledger and echoes its real GUID, ignoring hidden heroes and retired forms', () => {
    const f = petModelFixture('player-transform-movement-current'),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        move = (items, map = f.state().world.map_id) =>
            f.call('StateUpdate', { move_msg: { map_id: map, move: items } }),
        item = (uuid, x, extra = {}) => ({ uuid, info: { pos: { x, y: 250, z: -300 }, angle: 57, ...extra } })
    try {
        const graph = new TaskGraphs(f.tables).get(500002)
        edit((s) => {
            s.tasks = []
            const task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 6, s)]
            task.finish_nodes = [1] // independent current task controller checkpoint.
        })
        const world = f.state().world,
            manager = f.state().player.group_mgrs.find((r) => r.type === 1),
            owner = manager.groups.find((r) => r.id === manager.cur_group).control
        f.call('TransformStart', { tran_id: 300071 })
        const guid = f.state().world.transform.guid,
            moved = move([item(guid, 1234, { is_ground: 1, timestamp: '1800000000001' })]),
            confirmed = moved.find((p) => p.id === 11074)
        assert(confirmed, 'current form movement must receive its native11074 confirmation')
        const wire = decode(confirmed).move_msg
        assert.equal(wire.map_id, world.map_id)
        assert.equal(wire.move.length, 1)
        assert.equal(
            wire.move[0].uuid,
            guid,
            'native06029c4c accepts only the exact current form GUID while transformed',
        )
        assert.deepEqual(f.state().world.pos, { x: 1234, y: 250, z: -300 })
        assert.equal(wire.move[0].info.angle, 57)
        assert.equal(f.state().world.angle, 5700)
        assert.equal(f.state().world.fall_recovery.ground.angle, 5700)
        assert.equal(f.state().world.fall_recovery.ground.actor_guid, guid)
        const pos = structuredClone(f.state().world.pos)
        assert(!move([item(owner, 9999)]).some((p) => p.id === 11074))
        assert.deepEqual(f.state().world.pos, pos, 'a hidden hero cannot roll the player back during transformation')
        const combined = move([item(guid, 2345), item(owner, 8888)])
        assert.equal(decode(combined.find((p) => p.id === 11074)).move_msg.move[0].uuid, guid)
        assert.equal(f.state().world.pos.x, 2345)
        const unknown = ((17n << 56n) | (BigInt(0x400777) << 32n) | BigInt(f.session.id)).toString()
        assert(!move([item(unknown, 7777)]).some((p) => p.id === 11074))
        assert.equal(f.state().world.pos.x, 2345, 'GUID namespace alone cannot authorize a move')
        const before = f.state(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoStateUpdateBC') throw Error('transform-move-encode')
                return publish.call(this, name, ...args)
            }
            assert.throws(() => move([item(guid, 3456)]), /transform-move-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        assert.throws(() => move([item(guid, 3456), item(guid, 100000000)]), /Invalid coordinates/)
        assert.deepEqual(f.state(), before)
        // Controller expiry precedes its queued client TransformEnd.
        edit((s) => {
            s.tasks.find((r) => r.task_id === 500002).nodes = [makeNode(graph, 14, s)]
        })
        assert(!move([item(guid, 4567)]).some((p) => p.id === 11074))
        assert.equal(f.state().world.pos.x, 2345)
        f.call('TransformEnd')
        assert(!move([item(guid, 4567)]).some((p) => p.id === 11074))
        assert(move([item(owner, 4567)]).some((p) => p.id === 11074))
        assert.equal(f.state().world.pos.x, 4567)
        edit((s) => {
            s.tasks = []
        })
        f.call('TransformStart', { tran_id: 310095 })
        const localGuid = f.state().world.transform.guid
        assert.equal(f.state().world.transform.use_server_hp, false)
        assert(
            move([item(localGuid, 5678)]).some((p) => p.id === 11074),
            'the ordinary local-HP form also controls movement',
        )
        assert.equal(f.state().world.pos.x, 5678)
        const oldMap = f.state().world.map_id
        edit((s) => {
            s.world.map_id = oldMap === 100 ? 200 : 100
        })
        assert(!move([item(localGuid, 6789)]).some((p) => p.id === 11074), 'a receipt from another map is not current')
        assert.equal(f.state().world.pos.x, 5678)
        assert.deepEqual(
            f.state().player.group_mgrs.find((r) => r.type === 1),
            manager,
        )
    } finally {
        f.store.close()
    }
})
