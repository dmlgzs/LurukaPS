import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'

test('6702 sends newly unlocked map and level cards after 9123 without refreshing unrelated cards', (t) => {
    const f = achievementFixture('level-activity-gates', ':memory:', {
        prepareTables(tables) {
            const events = tables.get('game_events')
            tables.cache.set('game_events', [
                ...events,
                { id: 800010, type: 210, conditionS: '2554#101#1' },
                { id: 800011, type: 210, conditionS: '2004#25' },
                { id: 800012, type: 210, conditionS: '2004#20' },
            ])
        },
    })
    t.after(() => f.store.close())
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = [{ task_id: 106010, count: 1 }]
        s.world.map_id = 100
        f.game.systemUnlocks.prepare(s)
        Object.assign(s.player.basic_info, { lv: 24, exp: f.tables.find('player_level', 24).exp - 600 })
    })
    f.call('GetActiveReward', { u32s: [1] })
    f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    const packets = f.call('GetActiveValueReward', { u32: 1 })
    const map = packets.findIndex((p) => p.id === 9123)
    const ack = packets.findIndex((p) => p.id === 6702)
    assert.ok(map >= 0 && ack > map)
    const ids = packets
        .slice(map + 1, ack)
        .filter((p) => p.id === 10400)
        .flatMap((p) => f.protocol.decode('ActivitySync', p.payload).activitys.map((row) => row.id))
    assert.deepEqual(
        ids.filter((id) => id >= 800010 && id <= 800012),
        [800010, 800011],
    )
})

test('battle reward level-up refresh is atomic with experience on a borrowed activity ledger', () => {
    const now = 1800000000
    const f = achievementFixture('battle-level-gain', ':memory:', { now })
    try {
        const xp = f.tables.find('dungeon', 10023).userExp
        assert(xp > 0 && xp < f.tables.find('player_level', 29).exp)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 100
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            s.tasks = []
            f.game.systemUnlocks.prepare(s)
            Object.assign(s.player.basic_info, { lv: 29, exp: f.tables.find('player_level', 29).exp - xp })
            f.game.activities.entry(s, 70001).opened = now - 5 * 86400
        })
        // Isolate the actual combat transaction and reward writer. No dungeon replay.
        f.game.handlers.set(f.protocol.byName.get('CSProtoBattleInfoReduce').id, (c) => {
            grantRewards(c.tables, c.state, [{ itemtype: 10, itemid: 10, itemnum: xp }])
            return {}
        })
        const hit = () => f.call('BattleInfoReduce', { battle_info: [] })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10400).rsp) throw Error('battle-level-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(hit, /battle-level-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = hit()
        assert.equal(f.state().player.basic_info.lv, 30)
        assert.equal(packets.filter((p) => p.id === 10400).length, 1)
        assert.equal(packets.filter((p) => p.id === 10772).length, 1)
    } finally {
        f.store.close()
    }
})

test('6702 level gain updates the level event and seven-day target before the reward response', () => {
    const now = 1800000000
    const f = achievementFixture('active-level-gain', ':memory:', { now })
    const decode = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            f.game.systemUnlocks.prepare(s)
            Object.assign(s.player.basic_info, { lv: 29, exp: f.tables.find('player_level', 29).exp - 600 })
            f.game.activities.entry(s, 70001).opened = now - 5 * 86400
        })
        f.call('GetActiveReward', { u32s: [1] })
        const get = () => f.call('GetActiveValueReward', { u32: 1 })
        const packets = get()
        assert.equal(f.state().player.basic_info.lv, 30)
        const updates = packets.slice(
            0,
            packets.findIndex((p) => p.id === 6702),
        )
        assert(
            updates.some((p) => p.id === 10400),
            'level reward UI waits for 10400',
        )
        const info = decode(updates, 10400)
        assert.deepEqual(
            info.activitys.map((r) => r.id),
            [4001],
        )
        const reward = info.activitys[0].rewards.find((r) => r.id === 40010103)
        assert.deepEqual([reward.val, reward.state], [30, 1])
        const target = decode(updates, 10772).target_infos.find((r) => r.id === 10602)
        assert.equal(target.state, 1)
        assert.equal(target.progress, 30)
        assert(!get().some((p) => [10400, 10772].includes(p.id)))
        const claim = () => f.call('ActivityReward', { activity_id: 4001, reward_id_list: [40010103] })
        assert(decode(claim(), 10405).rewards.length)
        assert.deepEqual(decode(claim(), 10405).rewards, [])
    } finally {
        f.store.close()
    }
})
