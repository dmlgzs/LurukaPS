import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

test('11402 borrows both journals across deferred forks and a later 10705 detaches before writing', () => {
    const f = hitSpFixture('journal-deferred-fork'),
        pending = () => f.store.pending.get(f.account),
        mark = () => f.call('WorldDifficultyRedPointSet', { u32s: [100, 1, 1] }),
        encode = f.protocol.encode,
        sync = f.protocol.byId.get(11400).rsp,
        journals = ['breakDamageElements', 'serverBreakHurtReceipts']
    try {
        f.hit({ free: true })
        const original = pending(),
            before = structuredClone(original.state),
            disk = f.store.playerById.get(f.account)
        for (const key of journals) assert(Object.keys(before.combat[key]).length)
        f.protocol.encode = function (type, ...args) {
            if (type === sync) throw Error('redpoint-sync-failed')
            return encode.call(this, type, ...args)
        }
        assert.throws(mark, /redpoint-sync-failed/)
        assert.equal(pending(), original)
        assert.deepEqual(original.state, before)
        assert.deepEqual(f.store.playerById.get(f.account), disk)
        f.protocol.encode = encode

        const packets = mark(),
            next = pending().state
        assert(packets.some((packet) => packet.id === 11402))
        assert.deepEqual(next.worldDifficulties[100].redpoints, [1])
        assert.notEqual(next.combat, original.state.combat)
        assert.notEqual(next.combat.entities, original.state.combat.entities)
        for (const key of journals) assert.equal(next.combat[key], original.state.combat[key])
        assert.deepEqual(original.state, before)
        const saved = structuredClone(next.combat)
        f.hit({ free: true, param: '9837213638' })
        const written = pending().state.combat
        for (const key of journals) {
            assert.notEqual(written[key], next.combat[key])
            assert.equal(Object.keys(written[key]).length, Object.keys(saved[key]).length + 1)
        }
        assert.deepEqual(next.combat, saved)
        f.store.flushPending()
        const restored = f.state().combat
        for (const key of journals) assert.deepEqual(restored[key], JSON.parse(JSON.stringify(written[key])))
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
