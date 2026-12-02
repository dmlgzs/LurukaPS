import assert from 'node:assert/strict'
import { createWeeklyStoryFixture } from './weekly-story-current-fixture.js'

// Reuse the current intro/authority lifecycle and its explicit advanced save
// checkpoint. This is not a normal account receiving debug starter assets.
export function weeklyMutationFixture(name) {
    const f = createWeeklyStoryFixture(name)
    const call = (name, request = {}, nonce, who = f.session()) => {
        const frame = f.frame(name, request)
        if (nonce !== undefined) frame.seq = nonce
        return f.dispatch(frame, who)
    }
    const complete = (id = 101) => {
        f.enter(id)
        f.positionForTrigger()
        f.assertBossPublishedBeforeStory(f.trigger())
        call('PlayerStoryStop', { story_id: f.plan().story_id, op: 1 })
        f.advanceMs(3000)
        f.hurt()
        assert.equal(f.run().battle_complete, true)
        return f.chest()
    }
    return {
        ...f,
        call,
        edit: (fn) => f.store.transact(f.session().id, 0, fn),
        complete,
        claim: (box, times = 1, nonce, who) => call('StaminaBoxGet', { box_id: box.id, times }, nonce, who),
        tick: (seconds) => {
            f.advanceMs(seconds * 1000)
            return f.now()
        },
        decode: (packets) => {
            const reply = f.reply('StaminaBoxGet', packets)
            assert(reply, 'weekly reward response is missing')
            return reply
        },
    }
}
