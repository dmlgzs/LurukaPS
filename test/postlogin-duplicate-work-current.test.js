import test from 'node:test'
import assert from 'node:assert/strict'
import {
    watchAchievementWrites,
    checkAchievementWrites,
    hasAchievementWriteTracking,
} from '../src/achievement-write-sources.js'
import { acceptAchievementSources, pendingAchievementSources } from '../src/dirty-rows.js'

test('terminal achievement checks still notify retained writes without copying a discarded checkpoint', () => {
    const state = {
            player: { basic_info: { id: 1 } },
            home: { builds: [{ id: 1 }] },
            achievements: { entries: {} },
        },
        tables = {},
        reset = () => acceptAchievementSources(state, tables, 1, new Map()),
        dirty = () => pendingAchievementSources(state, tables, 1, new Map(), true),
        clone = globalThis.structuredClone
    // A row with its own prototype can only be copied by structuredClone, and
    // comparing never calls it. That makes each checkpoint countable.
    class Build {
        id = 1
    }
    const row = (state.home.builds[0] = new Build())
    let checkpoints = 0
    globalThis.structuredClone = (value, ...args) => {
        if (value === row) checkpoints++
        return Object.assign(new Build(), clone(value, ...args))
    }
    reset()
    const finish = watchAchievementWrites(state)
    try {
        const held = state.home.builds
        held.push({ id: 2 })
        checkAchievementWrites(state)
        assert.equal(checkpoints, 2, 'one initial snapshot and one intermediate checkpoint')
        assert(dirty().has('building-placement'))
        reset()
        checkAchievementWrites(state)
        assert.equal(dirty().size, 0, 'the intermediate checkpoint prevents repeated notifications')
        held.push({ id: 3 })
        finish()
        assert(dirty().has('building-placement'))
        assert.equal(checkpoints, 2, 'the terminal observation has no next checkpoint')
        assert.equal(hasAchievementWriteTracking(state), false)
        assert.equal(Object.getOwnPropertyDescriptor(state, 'home').get, undefined)
        finish()
        assert.equal(checkpoints, 2)
    } finally {
        globalThis.structuredClone = clone
        finish()
    }
})

test('terminal observer failures restore descriptors and remove transaction tracking', () => {
    const home = { builds: [{ id: 1 }] },
        state = { home },
        finish = watchAchievementWrites(state)
    void state.home
    Object.defineProperty(home, 'builds', {
        enumerable: true,
        get() {
            throw Error('terminal read failed')
        },
    })
    assert.throws(finish, /terminal read failed/)
    assert.equal(hasAchievementWriteTracking(state), false)
    assert.equal(Object.getOwnPropertyDescriptor(state, 'home').value, home)
})
