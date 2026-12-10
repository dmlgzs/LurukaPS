import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('current arena result reports elapsed time, plays stage3 then exits once without replaying entry or rewards', () => {
    const f = npc501Fixture('duel-settlement-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        const run = () => f.state().combat.npcDuel
        f.advance(1000)
        f.call('GamePause', { operate: true, game_time: String(f.nowMs) })
        f.advance(3000)
        f.call('GamePause', { operate: false, game_time: String(f.nowMs) })
        f.advance(79134)
        // A confirmed terminal score event is the authority, not client finish telemetry.
        f.store.transact(f.session.id, 0, (state) => {
            const r = state.combat.npcDuel
            r.scores = { 1: 1000, 2: 0 }
            r.scoreOutcome = {
                version: 1,
                atMs: f.nowMs,
                result: 1,
                reason: 1,
                source: 'death',
                scores: { ...r.scores },
            }
        })
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11807).rsp) throw Error('settlement-story-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.tick(), /settlement-story-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.tick(),
            result = f.decode(packets, 'SCProtoKiboDuelArenaResultInfoSync')[0],
            stages = f.decode(packets, 'SCProtoKiboDuelArenaInfoSync'),
            stories = f.decode(packets, 'SCProtoKiboDuelArenaStingerInfoSync')
        assert.equal(result.clearance_time, '80', 'official7169: effective80.134 seconds displays80')
        assert.equal(result.star, 0, 'remaining-time challenge checks are independent of display time')
        assert.deepEqual(
            stages.map((p) => p.status),
            [5, 6],
        )
        assert.equal(stories[0].stage, '3')
        const delay = Number(
            f.tables.get('game').find((r) => r.title === 'KIBO_DUEL_ARENA_MODE_SETTLEMENT_DELAY').value,
        )
        assert.equal(run().exit_at * 1000, f.nowMs + delay * 1000)
        const receipt = structuredClone(run().reward_receipt),
            records = structuredClone(f.state().kiboDuelRecords)
        assert.equal(f.decode(f.tick(), 'SCProtoKiboDuelArenaStingerInfoSync').length, 0)
        f.advance(delay * 1000 - 1)
        assert.equal(f.tick().length, 0)
        f.advance(1)
        const exit = f.tick()
        assert.deepEqual(
            f.decode(exit, 'SCProtoKiboDuelArenaInfoSync').map((p) => p.status),
            [7],
        )
        assert.deepEqual(f.decode(exit, 'SCProtoKiboDuelArenaResultInfoSync'), [result])
        assert.equal(f.decode(exit, 'SCProtoKiboInFightChange').length, 0)
        assert.deepEqual(run().reward_receipt, receipt)
        assert.deepEqual(f.state().kiboDuelRecords, records)
        assert.equal(f.tick().length, 0)
    } finally {
        f.close()
    }
})
