import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { entrustInstanceSnapshot } from '../src/entrust.js'

test('commission victory and its system unlock commit atomically after battle Journey reads', (t) => {
    const f = materialServerFixture('entrust-journey-unlock', { layoutVersion: 5 })
    t.after(() => f.close())
    const id = f.state().player.basic_info.id,
        now = f.game.clock(),
        encode = f.protocol.encode
    const read = (ps, cmd) =>
        ps.filter((p) => p.id === cmd).map((p) => f.protocol.decode(f.protocol.byId.get(cmd).rsp, p.payload))
    const grants = (ps) => read(ps, 10600).flatMap((msg) => msg.unlock_id)
    const disk = () => committedPlayer(f.store, id).persisted
    // Existing chapter prerequisites and a prior clear of 1-7 only.
    f.store.transact(id, 0, (s) => {
        s.tasks = []
        f.game.systemUnlocks.prepare(s)
        s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
        s.entrust.records[7] = {
            entrust_id: 7,
            entrust_star: 3,
            success_time: '1790000000',
            group_id: 1,
            difficulty_id: 0,
            entrust_start_bit: 7,
            first_reward_claimed: true,
        }
        s.activities[70001] = { opened: now - 5 * 86400, claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
    })
    f.login()
    assert(f.state().player.basic_info.lock_system.includes(1735))
    assert(!f.state().systemUnlockProgress.unlocked.includes(1735))
    f.call('EnterEntrust', { entrust_id: 8 })
    f.call('MultiCampaignPlayerLoadFinish')
    const stages = f.catalog.stages(8)
    for (const stage of stages.slice(0, -2)) {
        if (stage.type === 13) f.interact(stage.row.id)
        else f.hurt(stage.row.id)
    }
    f.advanceMs(95000)
    const last = stages.at(-2)
    assert.equal(f.run().stage_index, last.index)
    const before = structuredClone(f.state())
    try {
        f.protocol.encode = function (type, data, ...rest) {
            if (type === f.protocol.byId.get(10600).rsp && data.unlock_id.includes(1735))
                throw Error('commission-unlock-codec')
            return encode.call(this, type, data, ...rest)
        }
        assert.throws(() => f.hurt(last.row.id), /commission-unlock-codec/)
    } finally {
        f.protocol.encode = encode
    }
    assert.deepEqual(f.state(), before)
    assert(!disk().entrust.records[8])
    const goal = (frames) =>
        read(frames, 10772)
            .flatMap((msg) => msg.target_infos)
            .filter((row) => row.id === 10304)
    const instance = (frames) =>
        read(frames, 9001)
            .flatMap((p) => p.infos)
            .filter((info) => info.ins_id === 3690)
    const victory = f.hurt(last.row.id)
    assert.deepEqual(goal(victory), [{ id: 10304, progress: 2, state: 0 }])
    assert.deepEqual(instance(victory), [{ ins_id: 3690, ins_star: 3, success_time: '95', first_reward: false }])
    assert(!victory.some((p) => p.id === 9004))
    assert(victory.findIndex((p) => p.id === 9001) < victory.findIndex((p) => p.id === 9505))
    assert.deepEqual(
        read(victory, 9518).flatMap((p) => p.data.map((x) => x.star)),
        [1, 2],
    )
    assert.equal(grants(victory).filter((x) => x === 1735).length, 1)
    assert(victory.some((p) => p.id === 11880))
    for (const msg of read(victory, 5008)) if (msg.basic_info) assert(msg.basic_info.lock_system.includes(1735))
    const saved = disk()
    assert.equal(saved.entrust.records[8].entrust_star, 2)
    assert(saved.systemUnlockProgress.unlocked.includes(1735))
    assert(!saved.player.basic_info.lock_system.includes(1735))
    const login = f.login()
    assert(!grants(login).includes(1735))
    assert.deepEqual(goal(login), goal(victory))
    assert.deepEqual(instance(login), instance(victory))
    const record = saved.entrust.records[8]
    const project = (mask) =>
        entrustInstanceSnapshot(f.tables, { entrust: { records: { 8: { ...record, entrust_start_bit: mask } } } }, 8)
            .infos[0]
    assert.equal(project(5).ins_star, 5, 'the first and third objectives are distinct from the first two')
    assert(!project(7).auto_afk_unlocked, 'two separate two-star clears do not prove a three-star run')
    assert(!f.state().player.basic_info.lock_system.includes(1735))
    f.call('ReEnterEntrust', { entrust_id: 8 })
    f.call('MultiCampaignPlayerLoadFinish')
    const improved = []
    for (const stage of stages.slice(0, -1))
        improved.push(...(stage.type === 13 ? f.interact(stage.row.id) : f.hurt(stage.row.id)))
    assert.equal(f.state().entrust.records[8].entrust_star, 3)
    assert.deepEqual(instance(improved), [
        { ins_id: 3690, ins_star: 7, success_time: '0', first_reward: false, auto_afk_unlocked: true },
    ])
    assert.deepEqual(instance(f.login()), instance(improved))
    assert.deepEqual(
        read(improved, 9518).flatMap((p) => p.data.map((x) => x.star)),
        [3],
    )
    assert.equal(improved.filter((p) => p.id === 9004).length, 1)
    assert.deepEqual(goal(improved), [{ id: 10304, progress: 3, state: 1 }])
    assert(!grants(improved).includes(1735))
})
