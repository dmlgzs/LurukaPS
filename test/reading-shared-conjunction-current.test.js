import test from 'node:test'
import assert from 'node:assert/strict'
import { readingAchievementFixture } from './reading-achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'

test('current type28 owned-book grant retains reading conjunction completion and codec rollback through the shared consumer', () => {
    const f = readingAchievementFixture('reading-shared-conjunction-current'),
        packet = f.game.packet,
        grant = () => f.call('GMCommand', { command: Buffer.from('give 28 10003 1').toString('base64') })
    try {
        // Trusted owned-but-unread checkpoint. This validates type28 ownership,
        // not a claim that the retired11026 remains a current pickup sender.
        f.edit((s) =>
            grantRewards(f.tables, s, [
                { itemtype: 28, itemid: 10001, itemnum: 1 },
                { itemtype: 28, itemid: 10002, itemnum: 1 },
            ]),
        )
        const before = structuredClone(f.state())
        let intercepted = false
        f.game.packet = function (name, value, ...args) {
            if (name === 'CSProtoAchievementSync') {
                intercepted = true
                throw Error('shared reading conjunction codec')
            }
            return packet.call(this, name, value, ...args)
        }
        assert.throws(grant, /shared reading conjunction codec/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        f.game.packet = packet
        const frames = grant(),
            reading = f.wire(frames, 3020033)
        assert.deepEqual(reading.count, [1, 1, 1])
        assert(BigInt(reading.finish_time) > 0n)
        assert.equal(f.state().readingBooks[10003].book_state, 0)
        assert.equal(f.state().worldBossKillProgress, undefined)
        f.call('AchievementReward', { u32: 3020033 })
        assert.equal(f.state().achievements.entries[3020033].claimed, true)
        const owned = structuredClone(f.state().player.sbag_infos)
        f.call('AchievementReward', { u32: 3020033 })
        assert.deepEqual(f.state().player.sbag_infos, owned)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
