import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

function fixture(t, name) {
    const f = petModelFixture(name)
    t.after(() => f.store.close())
    const point = f.tables.position(f.tables.find('world_borthpos', 10001))
    f.store.transact(f.session.id, 0, (s) => {
        Object.assign(s.world, structuredClone(point))
        s.world.pos.x += 100
        s.world.points = []
    })
    const manager = f.state().player.group_mgrs.find((m) => m.type === 1)
    const hero = manager.groups.find((g) => g.id === manager.cur_group).control
    const move = (uuid) =>
        f
            .call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid, info: { pos: { ...point.pos, x: point.pos.x + 50 }, angle: 1 } }],
                },
            })
            .some((p) => p.id === 11074)
    const recover = () => f.call('WorldPoint', { point_id: point.point_id, is_stuck: true })
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    return { ...f, point, hero, move, recover, decode }
}

test('9132 unstuck restores the hero before position sync and ignores the retired form', (t) => {
    const f = fixture(t, 'unstuck-form')
    f.call('TransformStart', { tran_id: 300071 })
    const guid = f.state().world.transform.guid
    assert.throws(() => f.call('WorldPoint', { point_id: 10045, is_stuck: true }), { code: ErrorCode.PointInvalid })
    assert.equal(f.state().world.transform.guid, guid)
    const packets = f.recover()
    const end = packets.findIndex((p) => p.id === 10790)
    assert(end >= 0 && end < packets.findIndex((p) => p.id === 9103))
    assert.equal(f.decode(packets[end]).cur_tran_id, 0)
    assert.equal(f.state().world.transform, undefined)
    assert.equal(f.state().combat.entities[guid], undefined)
    assert.deepEqual(f.state().world.pos, f.point.pos)
    assert.equal(f.move(guid), false)
    assert.equal(f.move(f.hero), true)
    assert.deepEqual(f.state().world.points, [])
})

test('9132 unstuck clears an outstanding ride but ordinary same-map transfers retain it', (t) => {
    const f = fixture(t, 'unstuck-ride')
    f.call('GMCommand', modelCommand('give', [41, 500930, 1]))
    const mount = f.state().vehicles.find((v) => v.conf_id === 500930).guid
    f.call('WorldMapPlayerStatus', { status: 1, arg: mount })
    f.store.transact(f.session.id, 0, (s) => s.world.points.push(f.point.point_id))
    f.call('WorldPoint', { point_id: f.point.point_id })
    assert.equal(f.state().world.mount, mount)
    const frames = f
        .recover()
        .filter((p) => p.id === 9103)
        .map(f.decode)
    assert.deepEqual(
        frames.map((frame) => frame.cmd),
        [25, 19],
    )
    for (const payload of frames) {
        const player = payload.map_info.players[0]
        assert.equal(player.status, 0)
        assert.equal(player.mount, '0')
        assert.equal(player.mount_move, undefined)
    }
    assert.equal(f.state().world.status, 0)
    assert.equal(f.state().world.mount, '0')
    assert.equal(f.move(mount), false)
    assert.equal(f.move(f.hero), true)
    f.call('WorldMapPlayerStatus', { status: 0 })
    assert.equal(f.state().world.status, 0)
})
