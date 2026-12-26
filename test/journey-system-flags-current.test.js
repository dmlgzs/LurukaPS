import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { preparedSystemAccess, preparedSystemFlags } from '../src/system-access.js'
import { journeySystemFacts } from '../src/journey-unlocks.js'
import { ErrorCode } from '../src/error-codes.js'

test('one lock projection check per journey observation, with independent and fail-closed flags', () => {
    const f = achievementFixture('journey-system-flags')
    try {
        const ids = [57, 165, 706, 5004],
            state = structuredClone(f.state())
        const expected = new Map(ids.map((id) => [id, preparedSystemAccess(f.tables, state, id)]))
        const basic = state.player.basic_info
        const locks = basic.lock_system
        let reads = 0
        Object.defineProperty(basic, 'lock_system', {
            get() {
                reads++
                return locks
            },
        })
        const flags = journeySystemFacts(f.tables, ids, state)
        assert.deepEqual(flags, expected)
        assert.equal(reads, 1)
        flags.clear()
        assert.deepEqual(preparedSystemFlags(f.tables, state, ids), expected)
        locks.push(locks[0])
        assert.throws(() => journeySystemFacts(f.tables, ids, state), { code: ErrorCode.GameConfig })
        delete state.systemUnlockProgress
        assert.deepEqual(journeySystemFacts(f.tables, ids, state), new Map(ids.map((id) => [id, false])))
    } finally {
        f.store.close()
    }
})
