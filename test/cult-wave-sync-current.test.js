import test from 'node:test'
import assert from 'node:assert/strict'
import { rankFixture } from './cult-rank-fixture.js'

const world = (f, frames) =>
    frames.filter((p) => p.id === 9103).map((p) => f.protocol.decode(f.protocol.byId.get(9103).rsp, p.payload))
test('10705 retires partial cultivation slots once and retains survivors across 9596 refresh', (t) => {
    const f = rankFixture('cult-partial-deaths')
    t.after(() => f.store.close())
    f.prepare()
    f.enter()
    const run = f.state().cultTrial
    const key = run.map_id + ':' + run.object_ids[0]
    const group = () => f.state().worldObjects[key].expand_data.battle_group
    const initial = group().monsters
    assert(initial.length >= 3)
    const dead = initial[1]
    const hit = {
        uint64_dic: [run.pets[0].guid, dead.uid],
        battle_info: [
            {
                hurt_info: {
                    from_id: '1',
                    tar_id: '2',
                    hp_change: -dead.hp,
                    dmg_inc_id: 1001,
                    verify_info: { op_time: '0' },
                },
            },
        ],
        base_time: String(f.game.clock() * 1000 + 1),
    }
    const before = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (kind, value) {
            if (kind === f.protocol.byId.get(9103).rsp && value.cmd === 4) throw Error('cult-death-sync')
            return encode.call(this, kind, value)
        }
        assert.throws(() => f.call('BattleInfoReduce', hit), /cult-death-sync/)
    } finally {
        f.protocol.encode = encode
    }
    assert.deepEqual(f.state(), before)
    const frames = f.call('BattleInfoReduce', hit)
    const changes = world(f, frames)
    assert.equal(changes.length, 1)
    assert.equal(changes[0].cmd, 4)
    assert.equal(changes[0].map_info.objs.length, 1)
    const row = changes[0].map_info.objs[0],
        shown = row.expand_data.battle_group
    assert.equal(row.obj_id, run.object_ids[0])
    assert.equal(row.active, true)
    assert.equal(row.complete, false)
    const living = initial.map((_, i) => i).filter((i) => i !== 1)
    assert.deepEqual(shown.world_indexes, living)
    assert.equal(shown.monsters.length, initial.length)
    assert.equal(shown.monsters[1].id, dead.id)
    assert.equal(shown.monsters[1].hp, 0)
    assert(!shown.monsters[0].id)
    assert.deepEqual(group().world_indexes, living)
    assert.equal(group().monsters[1].hp, 0)
    assert.equal(group().monsters[0].uid, initial[0].uid)
    assert.equal(f.state().cultTrial.current_wave, 1)
    assert.deepEqual(world(f, f.call('BattleInfoReduce', hit)), [])
    f.call('MultiCampaignPlayerLoaded')
    assert.deepEqual(group().world_indexes, living)
    assert.equal(f.state().combat.entities[dead.uid].hp, 0)
})
