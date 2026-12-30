import test from 'node:test'
import assert from 'node:assert/strict'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

// 6033 EnhanceOrnament {guid, op} -> SCEnhanceOrnament {suc}.
// The client op encoding/materials/cost are not defined by any exported 1.0.2.2
// table, column or enum (see handlers/enhance-ornament.js), so the handler must
// reject an unresolved op explicitly - never return a fake suc or mutate state.
test('6033 rejects malformed identities and unknown ornaments without touching state', () => {
    const f = ornamentFixture('ornament-enhance-identity')
    try {
        const saved = structuredClone(f.state()),
            owned = saved.ornaments[0].guid
        const entry = f.game.handlers.get(6033)
        assert.equal(typeof entry, 'function')
        const ctx = { state: f.state() }
        for (const [request, code] of [
            [{}, ErrorCode.EnhanceOrnamentParam],
            [{ guid: 0, op: 1 }, ErrorCode.EnhanceOrnamentParam],
            [{ guid: -1, op: 1 }, ErrorCode.EnhanceOrnamentParam],
            [{ guid: 0x100000000, op: 1 }, ErrorCode.EnhanceOrnamentParam],
            [{ guid: owned, op: -1 }, ErrorCode.EnhanceOrnamentParam],
            [{ guid: owned, op: 0x100000000 }, ErrorCode.EnhanceOrnamentParam],
            [{ guid: 0xffffffff, op: 0 }, ErrorCode.OrnamentNotExist],
        ])
            assert.throws(() => entry(ctx, request), (e) => e.code === code, JSON.stringify(request))
        assert.deepEqual(f.state(), saved)
    } finally {
        f.store.close()
    }
})

test('6033 never fakes success for an owned ornament and repeated requests stay inert', () => {
    const f = ornamentFixture('ornament-enhance-op')
    try {
        const item = f.state().ornaments[0],
            saved = structuredClone(f.state())
        for (const op of [0, 1, 2, 0xffffffff]) {
            assert.throws(
                () => f.call('EnhanceOrnament', { guid: item.guid, op }),
                (e) => e.code === ErrorCode.EnhanceOrnamentParam,
            )
            assert.deepEqual(f.state(), saved)
        }
        // No material/ornament consumption and no enhancement progress on rejection.
        assert.equal(f.state().ornaments.length, saved.ornaments.length)
        assert.equal(f.state().ornamentEnhanceProgress, undefined)
        assert.deepEqual(
            f.state().ornaments.find((o) => o.guid === item.guid),
            saved.ornaments.find((o) => o.guid === item.guid),
        )
    } finally {
        f.store.close()
    }
})
