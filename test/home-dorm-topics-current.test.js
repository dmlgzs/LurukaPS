import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'

test('6215 publishes the full unfinished topic list on a new grant and never rerolls the earlier choices', (t) => {
    const f = petModelFixture('dorm-topic-grant-current')
    t.after(() => f.store.close())
    const grant = (id) => f.call('GMCommand', modelCommand('give', [1, id, 1]))
    const topics = (frames) =>
        frames
            .filter((p) => p.id === 6215)
            .map((p) => f.protocol.decode(f.protocol.byId.get(6215).rsp, p.payload).storys)
    const check = (frames, heroId) => {
        const all = topics(frames)
        assert.equal(all.length, 1)
        const item = all[0].find((row) => row.heor_id === heroId)
        const pool = f.tables.get('home_dorm_scene').find((row) => row.heroId === heroId).dailyStory
        assert(pool.split('|').some((p) => Number(p.split('#')[0]) === item.story_id))
        return item
    }
    const first = check(grant(108002), 108002)
    const before = structuredClone(f.state()),
        encode = f.protocol.encode
    f.protocol.encode = function (type, ...rest) {
        if (type === this.byId.get(6215).rsp) throw Error('topic-grant-rollback')
        return encode.call(this, type, ...rest)
    }
    try {
        assert.throws(() => grant(108001), /topic-grant-rollback/)
    } finally {
        f.protocol.encode = encode
    }
    assert.deepEqual(f.state(), before)
    const secondBatch = grant(108001)
    const second = check(secondBatch, 108001)
    assert.deepEqual(check(secondBatch, 108002), first)
    assert.deepEqual(topics(grant(108001)), [])
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
    })
    f.call('EnterHome', { creator_id: f.session.id })
    f.call('HomeHeroStoryReward', { storys: first })
    const next = grant(104001)
    check(next, 104001)
    assert.deepEqual(check(next, 108001), second)
    assert(!topics(next)[0].some((row) => row.heor_id === 108002))
    f.store.flushPending()
    const saved = committedPlayer(f.store, f.session.id).persisted.home.dormTopics.heroes
    assert(saved[108002].complete)
    assert.equal(saved[108001].story_id, second.story_id)
    assert.deepEqual(topics(f.call('EnterGame', { open_id: f.name }, {})), topics(next))
})
