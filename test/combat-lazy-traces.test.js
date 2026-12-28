import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

test('10705 only detaches appended traces and preserves the accepted batch on ACK failure', () => {
    const f = hitSpFixture('lazy-combat-traces'),
        encode = f.protocol.encode,
        pending = () => f.store.pending.get(f.account).state
    try {
        f.hit()
        f.store.transact(
            f.account,
            0,
            (s) => {
                s.bossBattleTrace = [{ time: 1 }]
                s.combat.nearDeathReports = [{ time: 2 }]
            },
            { defer: true },
        )
        const prior = pending(),
            before = structuredClone(prior)
        f.attributes(f.heroes[0], { 105: 0 })
        const untouched = pending()
        assert.equal(untouched.combat.energyTrace, prior.combat.energyTrace)
        assert.equal(untouched.bossBattleTrace, prior.bossBattleTrace)
        assert.equal(untouched.combat.nearDeathReports, prior.combat.nearDeathReports)
        const saved = structuredClone(untouched)
        f.protocol.encode = function (name, ...args) {
            if (name === f.protocol.byId.get(10706).rsp) throw Error('trace-ack-failed')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => f.hit({ loss: -100000 }), /trace-ack-failed/)
        assert.deepEqual(pending(), saved)
        f.protocol.encode = encode
        f.hit({ loss: -100000 })
        const accepted = f.state().combat
        assert.equal(accepted.energyTrace.length, saved.combat.energyTrace.length + 1)
        assert.equal(accepted.nearDeathReports.length, saved.combat.nearDeathReports.length + 1)
        assert.deepEqual(untouched, saved)
        assert.deepEqual(prior, before)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
