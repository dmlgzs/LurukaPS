import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'

function updates(f, packets) {
    return packets
        .filter((p) => p.id === 18006)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(18006).rsp, p.payload).one_task)
}

test('material victory delivers 18006 before settlement and only paid stamina updates the daily task', (t) => {
    const f = materialServerFixture('bp-victory-before-chest', { layoutVersion: 5, previousClears: [10201, 10202] })
    t.after(() => f.close())
    f.begin(10203)
    assert.equal(f.run().dungeon_id, 31270)
    const last = f.catalog
        .stages(10203, 'material')
        .filter((s) => s.type === 50)
        .at(-1)
    while (f.run().stage_index < last.index) assert.equal(updates(f, f.advance()).length, 0)
    assert.equal(updates(f, f.hurt(last.row.id, { partial: true })).length, 0)
    const before = f.stamina()
    const saved = structuredClone(f.state()),
        packet = f.game.packet
    try {
        f.game.packet = function (name, ...args) {
            if (name === 'SCProtoBattlePassBatchTaskSync') throw Error('pass-victory-rollback')
            return packet.call(this, name, ...args)
        }
        assert.throws(() => f.advance(), /pass-victory-rollback/)
        assert.deepEqual(f.state(), saved)
    } finally {
        f.game.packet = packet
    }
    const won = f.advance()
    const tasks = updates(f, won)
    assert.equal(f.run().battle_complete, true)
    assert.deepEqual(
        tasks.map((r) => [r.task_id, r.curr_count, r.state]),
        [[1001204, 1, 0]],
    )
    const result = won.findIndex(
        (p) => p.id === 9513 && f.protocol.decode(f.protocol.byId.get(9513).rsp, p.payload).status === 4,
    )
    assert(result > won.findIndex((p) => p.id === 18006))
    assert.equal(f.stamina(), before)
    const claim = () => f.call('StaminaBoxGet', { box_id: f.chest().id, times: 3 })
    const paid = claim()
    assert.equal(before - f.stamina(), 90)
    assert.deepEqual(
        updates(f, paid).map((r) => [r.task_id, r.curr_count]),
        [[1001102, 90]],
    )
    assert.deepEqual(updates(f, claim()), [])
})
