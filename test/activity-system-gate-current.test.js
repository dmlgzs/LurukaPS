import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { ErrorCode } from '../src/error-codes.js'

test('one synchronous activity snapshot validates the common system once while preserving fresh per-row admission', () => {
    const f = petModelFixture('activity-system-gate-current'),
        catalog = f.game.activities,
        isUnlocked = SystemUnlocks.prototype.isUnlocked,
        active = catalog.active,
        rankFacts = catalog.rankFacts,
        now = f.game.clock()
    let reads = 0,
        activeDepth = 0,
        rankDepth = 0,
        legacy = false
    SystemUnlocks.prototype.isUnlocked = function (state, id) {
        if (id === 34 && activeDepth > 0 && rankDepth === 0) reads++
        return isUnlocked.call(this, state, id)
    }
    catalog.active = function (row, state, clock, commonGate) {
        activeDepth++
        try {
            return active.call(this, row, state, clock, legacy ? undefined : commonGate)
        } finally {
            activeDepth--
        }
    }
    catalog.rankFacts = function (...args) {
        rankDepth++
        try {
            return rankFacts.apply(this, args)
        } finally {
            rankDepth--
        }
    }
    const render = (state, eachRow = false) => {
        reads = 0
        legacy = eachRow
        const payload = catalog.snapshot(state, now, { state, now, id: f.session.id }),
            bytes = f.protocol.encode(f.protocol.byName.get('CSProtoActivitySync').rsp, payload)
        return { state, payload, bytes, reads }
    }
    const compare = (source) => {
        const before = structuredClone(source),
            old = render(structuredClone(source), true),
            current = render(structuredClone(source))
        assert(old.reads > 1, 'current data must contain multiple admitted-window activity candidates')
        assert.equal(current.reads, 1, 'the common gate must be checked once, not once per activity')
        assert.deepEqual(current.payload, old.payload)
        assert.deepEqual(current.bytes, old.bytes)
        assert.deepEqual(current.state, old.state)
        assert.deepEqual(source, before)
        return current
    }
    try {
        if (f.store.layoutVersion === 5) f.store.setOnline(f.session.id, true, f.session.token)
        assert.equal(isUnlocked.call(f.game.systemUnlocks, f.state(), 34), false)
        const closed = compare(f.state())
        assert.equal(closed.payload.activitys.length, 0)
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted post-main checkpoint: exercise a real prepared unlock,
            // not a replay of the entire chapter before reading the activity UI.
            state.tasks = []
            state.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
            f.game.systemUnlocks.prepare(state)
        })
        assert.equal(isUnlocked.call(f.game.systemUnlocks, f.state(), 34), true)
        const source = structuredClone(f.state()),
            open = compare(source)
        assert(open.payload.activitys.length > 0, 'a new observation must see the legitimate system unlock')
        const item = open.payload.activitys[0],
            damaged = structuredClone(source)
        damaged.activities[item.id] ??= { claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
        damaged.activities[item.id].quick_unlock_status = 2
        assert.throws(() => render(damaged), { code: ErrorCode.GameConfig })
        const retained = structuredClone(source)
        assert.equal(render(retained).reads, 1)
        assert.equal(render(retained).reads, 1, 'the same state object is checked anew on another snapshot')
        retained.systemUnlockProgress.unlocked.push(retained.systemUnlockProgress.unlocked[0])
        assert.throws(
            () => render(retained),
            { code: ErrorCode.GameConfig },
            'a later snapshot must revalidate retained data',
        )
        const oldSource = structuredClone(source)
        delete oldSource.systemUnlockProgress
        const fallback = render(structuredClone(oldSource)),
            oldFallback = render(structuredClone(oldSource), true)
        assert.equal(fallback.reads, 0)
        assert.deepEqual(fallback.payload, oldFallback.payload)
        assert.deepEqual(fallback.state, oldFallback.state)
    } finally {
        SystemUnlocks.prototype.isUnlocked = isUnlocked
        catalog.active = active
        catalog.rankFacts = rankFacts
        f.store.close()
    }
})
