import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
test('confirmed no-reward Star Sand Scar claim syncs completion without loot and remains idempotent', () => {
    // The current tables no longer reference the missing drop in either row.
    // Recreate the legacy positive and negative controls only in this fixture.
    const { store, session, protocol, game, tables } = achievementFixture('empty-star-sand', ':memory:', {
        prepareTables(t) {
            const plays = t.indexById('playable')
            for (const id of [62305, 62090]) plays.set(id, { ...plays.get(id), statusReward: '30', playScore: '' })
        },
    })
    try {
        const a = session,
            entry = protocol.byName.get('CSProtoPlayableScoreReward')
        store.transact(a.id, 0, (state) => {
            state.world.map_id = 100
            // Only the completed playable is required. Fabricated story
            // completions would trigger unrelated system and achievement updates.
            state.playableFinishes = { 62305: { play_id: 62305, map_id: 100, score: 0, reward_info: 0 } }
        })
        const before = store.load(a.id).state.player
        const call = (value) =>
            game
                .dispatch(session, { id: entry.id, seq: 10240, payload: protocol.encode(entry.req, value) })
                .map((packet) => ({
                    name: protocol.byId.get(packet.id).name,
                    data: protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
                }))
        const packets = call({ play_id: 62305, reward_info: '2' }),
            reply = packets.find((packet) => packet.name === entry.name).data
        assert.deepEqual(reply.rewards.rewards, [])
        assert.deepEqual(reply.drop_id, [])
        assert.equal(store.load(a.id).state.playableFinishes[62305].reward_info, 2)
        assert.deepEqual(store.load(a.id).state.player.sbag_infos, before.sbag_infos)
        assert.deepEqual(store.load(a.id).state.player.basic_info, before.basic_info)
        assert.ok(
            packets.some(
                (packet) =>
                    packet.name === 'CSProtoPlayableSync' &&
                    packet.data.finish.some((finish) => finish.play_id === 62305 && finish.reward_info === 2),
            ),
        )
        assert.deepEqual(
            call({ play_id: 62305, reward_info: '2' }).find((packet) => packet.name === entry.name).data.rewards
                .rewards,
            [],
        )
        assert.equal(store.load(a.id).state.playableFinishes[62305].reward_info, 2)
        assert.throws(() => call({ play_id: 62305, reward_info: '4' }), /tier not achieved/)
        store.transact(a.id, 0, (state) => {
            state.playableFinishes[62090] = { play_id: 62090, map_id: 100, score: 0, reward_info: 0 }
        })
        assert.throws(() => call({ play_id: 62090, reward_info: '2' }), /Unknown world drop/)
        assert.equal(store.load(a.id).state.playableFinishes[62090].reward_info, 0)
    } finally {
        store.close()
    }
})
