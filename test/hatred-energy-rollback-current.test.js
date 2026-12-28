import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

test('a hatred report that fails to encode gives back the energy it settled', () => {
    const f = hitSpFixture('hatred-energy-rollback-current', { heroIds: [108001] })
    const { encode } = f.protocol
    try {
        const hero = f.heroes[0],
            report = (inc) =>
                f.call('PlayerHatredIncSync', {
                    inc,
                    info: { id: String(f.account), target_obj_ids: [f.targets[0]] },
                }),
            sp = () => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === hero).sp
        f.attributes(hero, { 110: 4170 })
        report(true)
        // The first report joins the pending combat state the next one forks.
        assert(f.store.pending.has(f.account))
        f.advance(5000)
        const before = structuredClone(f.state())
        f.protocol.encode = function (name, ...args) {
            if (/ObjBattleInfoSync/.test(name)) throw Error('energy-notice-failed')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => report(false), /energy-notice-failed/)
        assert.deepEqual(f.state(), before)
        f.protocol.encode = encode
        report(false)
        assert.equal(sp(), 2, 'five seconds at 0.417 are credited exactly once')
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
