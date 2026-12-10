import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { heroSkillSlotBindings } from '../src/battle.js'

const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.000002, `${actual} ~= ${expected}`)
test('accepted hit SP uses current effect source, per-source interval, fresh active cast and atomic hurt receipts', () => {
    const f = hitSpFixture('combat-hit-sp-current')
    try {
        const hero = f.heroes[0],
            other = f.heroes[1]
        f.attributes(hero, { 105: 5000, 228: 2500 })
        const cast = f.start(),
            first = f.hit({ free: true })
        near(f.total(hero), 1.1725) // .67 * (1 + .5 + .25), no natural recovery.
        near(f.total(other), 0.58625)
        f.call('BattleInfoReduce', first.request)
        near(f.total(hero), 1.1725)
        f.hit({ target: f.targets[1] })
        near(f.total(hero), 1.1725, 'another target cannot bypass this same source timer')
        f.advance(9998)
        f.hit()
        near(f.total(hero), 1.1725)
        f.advance(1)
        f.hit()
        near(f.total(hero), 2.345)
        f.call('SkillStart', cast) // Duplicate/old start does not clear the timer.
        f.hit()
        near(f.total(hero), 2.345)
        f.start(hero, 19999994) // PassiveSubSkillPlayer does not transmit177.
        f.hit()
        near(f.total(hero), 2.345)
        f.start()
        f.hit()
        near(f.total(hero), 3.5175, 'native active start clears this actor timer')
        f.hit({ param: '9007199254740993' })
        f.hit({ param: '9007199254740994' })
        near(f.total(hero), 5.8625, 'adjacent uint64 source parameters remain distinct')
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10009).rsp) throw Error('hit-sp-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.hit({ param: '9007199254740995' }), /hit-sp-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
        } finally {
            f.protocol.encode = encode
        }
        f.hit({ param: '9007199254740995' })
        near(f.total(hero), 7.035)
        f.call('GamePause', { operate: true, game_time: String(f.time()) })
        f.advance(20000)
        f.call('GamePause', { operate: false, game_time: String(f.time()) })
        f.hit({ param: '9007199254740995' })
        near(f.total(hero), 7.035, 'paused time does not expire native local-time intervals')
        f.advance(9999)
        f.hit({ param: '9007199254740995', loss: -1000 })
        near(f.total(hero), 8.2075, 'a killing blow keeps its previously admitted source')
        const noHp = f.hit({ target: f.targets[1], param: '9007199254740996', loss: null })
        near(f.total(hero), 9.38)
        f.start()
        f.call('BattleInfoReduce', noHp.request)
        near(f.total(hero), 9.38, 'omitted HP still uses the global damage receipt across a new active cast')
        f.store.transact(f.account, 0, (state) => {
            state.player.heros_info.battle_infos.find((h) => h.hero_id === hero).sp = 100
            state.combat.energyRemainders[hero] = 0
        })
        const actor = f.state().player.heros_info.heros.find((h) => h.guid === hero),
            [ultimate] = [...heroSkillSlotBindings(f.tables, f.state(), actor)].find(([, slots]) => slots.has(4))
        f.start(hero, ultimate)
        near(f.total(hero), 0)
        f.hit({ target: f.targets[1], snapshotSp: 10000 })
        near(
            f.total(hero),
            1.1725,
            'a late pre-spend snapshot does not refund the ultimate; only verified hit gain applies',
        )
    } finally {
        f.close()
    }
})
