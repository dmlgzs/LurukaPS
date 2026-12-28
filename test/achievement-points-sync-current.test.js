import assert from 'node:assert/strict'
import test from 'node:test'
import { petModelFixture } from './pet-model-fixture.js'
import { achievementPoints } from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'

test('9905 sends only new point state after a full login, pays both currencies once and rolls back a failed sync', () => {
    const f = petModelFixture('achievement-points-current')
    const session = {}
    const decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload)
    const syncs = (packets) => packets.filter((p) => p.id === 9900).map(decode)
    const claim = (id) => f.call('GetAchievementPointReward', { u32: id }, session)
    try {
        const rows = f.tables.get('achievement')
        // Isolate the point-award contract with enough trusted completion
        // receipts for one tier. Neither login nor claiming creates history.
        f.store.transact(f.session.id, 0, (state) => {
            for (const row of rows) {
                if (achievementPoints(f.tables, state) >= 100) break
                if (state.achievements.entries[row.id]?.finishTime || /&&|\|\|/.test(row.finishCondition)) continue
                state.achievements.entries[row.id] = { value: row.param, finishTime: 1799999998, claimed: false }
            }
        })
        const login = f.call('EnterGame', { open_id: f.name }, session)
        const [full] = syncs(login)
        assert.equal(full.achievements.length, rows.length)
        assert.equal(full.groups.length, f.tables.get('achievement_group').length)
        assert.equal(full.last_achievement_award_point, 0)
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        const wallet = () => f.state().player.basic_info
        assert.throws(() => claim(2), { code: ErrorCode.AchievementCantReward })
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9900).rsp) throw Error('point-sync-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => claim(1), /point-sync-codec/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.protocol.encode = encode
        }
        const packets = claim(1),
            reply = packets.find((p) => p.id === 9905)
        assert.deepEqual(syncs(packets), [
            { groups: [], achievements: [], last_achievement_award_point: 100, achievement_medals: [] },
        ])
        assert(packets.findIndex((p) => p.id === 9900) < packets.indexOf(reply))
        assert.deepEqual(
            decode(reply).rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
            [
                [10, 1, 100],
                [10, 2, 2000],
            ],
        )
        assert.equal(wallet().diamond, before.player.basic_info.diamond + 100)
        assert.equal(wallet().gold, before.player.basic_info.gold + 2000)
        const retry = claim(1)
        assert.deepEqual(syncs(retry), [])
        assert.deepEqual(decode(retry.find((p) => p.id === 9905)).rewards, [])
        assert.equal(wallet().diamond, before.player.basic_info.diamond + 100)
        assert.equal(wallet().gold, before.player.basic_info.gold + 2000)
        assert.throws(() => claim(2), { code: ErrorCode.AchievementCantReward })
        assert.equal(f.state().achievements.lastAwardPoint, 100)

        // The final two points can come from a condition first observed
        // by 9905 itself. It must be evaluated before granting currency.
        const goal = rows.find((r) => r.finishCondition === '2004#20')
        f.store.transact(f.session.id, 0, (state) => {
            let points = achievementPoints(f.tables, state)
            for (const row of rows) {
                if (points >= 200 - goal.achPoint) break
                if (
                    row.achPoint !== 2 ||
                    row.finishCondition.includes('2004#') ||
                    state.achievements.entries[row.id]?.finishTime
                )
                    continue
                state.achievements.entries[row.id] = { value: row.param, finishTime: 1799999998, claimed: false }
                points += row.achPoint
            }
            state.player.basic_info.lv = 20
        })
        assert(achievementPoints(f.tables, f.state()) < 200)
        const second = claim(2)
        const [delta] = syncs(second)
        assert.equal(delta.last_achievement_award_point, 200)
        assert(delta.achievements.length < rows.length)
        assert(delta.achievements.some((row) => row.id === goal.id && row.finish_time === '1800000000'))
        assert.equal(second.filter((p) => p.id === 9901 && decode(p).id === goal.id).length, 1)
        assert.equal(wallet().gold, before.player.basic_info.gold + 4000)
    } finally {
        f.store.close()
    }
})
