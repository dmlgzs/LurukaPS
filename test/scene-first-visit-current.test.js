import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'

test('current first scene visit requires completed presentation and persists once across notification rollback and relogin', async () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:')
    let now = 1800000000,
        seq = 1
    const game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 }),
        session = {},
        call = (name, data = {}, current = session) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(current, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        target = tables.get('achievement').find((row) => row.finishCondition === '15092#101'),
        point = tables.get('world_borthpos').find((row) => row.cityId === 101 && row.mainPoint === 1),
        decode = (frame) => protocol.decode(protocol.byId.get(frame.id).rsp, frame.payload),
        encode = protocol.encode
    try {
        assert(target && point && tables.find('world_city', 101).type === 1)
        assert(achievementCatalogue(tables).rules.get(target.id).supported)
        call('EnterGame', { open_id: 'scene-first-visit-current' })
        store.transact(session.id, 0, (s) => {
            // Private ordinary-map access checkpoint, not a full story replay.
            s.tasks = []
            delete s.pendingTaskScene
            delete s.storyCampaign
        })
        call('EnterWorldMap', { map_id: 101, point_id: point.id })
        assert.equal(state().world.map_id, 101)
        assert.equal(state().sceneFirstVisits, undefined, 'starting a transfer is not completed presentation')
        assert(!state().achievements.entries[target.id]?.finishTime)
        const before = state(),
            disk = sql(),
            sync = protocol.byName.get('CSProtoAchievementSync')
        protocol.encode = function (type, ...args) {
            if (type === sync.rsp) throw Error('scene-first-visit-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => call('MapLoadFinish'), /scene-first-visit-codec/)
        protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        const frames = call('MapLoadFinish'),
            update = frames.find((frame) => frame.id === sync.id)
        assert(update, 'completion must publish the actual achievement change')
        assert(!frames.some((frame) => frame.id === protocol.byName.get('CSProtoMapLoadFinish').id))
        const row = decode(update).achievements.find((entry) => entry.id === target.id)
        assert.deepEqual(row.count, [1])
        assert.equal(Number(row.finish_time), now)
        assert.equal(state().sceneFirstVisits.maps[101], now)
        const accepted = structuredClone(state().sceneFirstVisits)
        now += 10
        const repeated = call('MapLoadFinish')
        assert(!repeated.some((frame) => frame.id === sync.id))
        assert.deepEqual(state().sceneFirstVisits, accepted, 'repeat notifications preserve first accepted time')
        const award = call('AchievementReward', { u32: target.id }),
            ack = award.find((frame) => frame.id === protocol.byName.get('CSProtoAchievementReward').id)
        assert.deepEqual(decode(ack).rewards, [])
        assert.equal(state().achievements.entries[target.id].claimed, true)
        const cold = {}
        call('EnterGame', { open_id: 'scene-first-visit-current' }, cold)
        assert.deepEqual(state().sceneFirstVisits, accepted)
        assert.equal(state().achievements.entries[target.id].claimed, true)

        const { recordSceneFirstVisit } = await import('../src/scene-first-visits.js')
        const unknown = structuredClone(state())
        unknown.sceneFirstVisits = { version: 2, future: 'preserved' }
        const saved = structuredClone(unknown)
        assert.equal(recordSceneFirstVisit(tables, unknown, now), false)
        assert.deepEqual(unknown, saved, 'unknown optional history does not block or rewrite normal loading')
        const legacy = structuredClone(state())
        delete legacy.sceneFirstVisits
        legacy.worldHistory = [{ map_id: 101 }]
        legacy.achievements.entries[target.id] = { value: 1, finishTime: 0, claimed: false }
        assert.deepEqual(
            achievementSnapshot(tables, legacy, now).achievements.find((entry) => entry.id === target.id).count,
            [0],
            'return stack and current coordinates do not fabricate a completed visit',
        )
    } finally {
        protocol.encode = encode
        store.close()
    }
})
