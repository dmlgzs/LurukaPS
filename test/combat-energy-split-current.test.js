import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { nextCombatEnergyAt } from '../src/combat-energy.js'

const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.000002, `${actual} ~= ${expected}`)

test('natural and explicit SP fractions cannot combine early; deadlines, replay, caps and old carry retain their semantics', () => {
    const f = hitSpFixture('combat-energy-split-current', { heroIds: [108001] })
    try {
        const hero = f.heroes[0],
            sp = () => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === hero).sp,
            natural = () => (f.state().combat.energyNaturalRemainders?.[hero] ?? 0) / 1000,
            explicit = () => (f.state().combat.energyRemainders?.[hero] ?? 0) / 1000,
            pulse = () => f.call('BattleInfoReduce', { base_time: String(f.time()), battle_info: [] })
        f.attributes(hero, { 110: 4170 })
        f.call('PlayerHatredIncSync', { inc: true, info: { id: String(f.account), target_obj_ids: [f.targets[0]] } })
        f.start(hero, 10800112)
        f.advance(2000)
        const first = f.hit({ owner: hero, cfg: 108001062, skill: 10800112 })
        assert.equal(sp(), 0, '0.834 natural plus0.31 explicit must not display1')
        near(natural(), 0.834)
        near(explicit(), 0.31)
        f.call('BattleInfoReduce', first.request)
        near(explicit(), 0.31, 'a repeated hurt cannot refill either pool')
        assert.equal(nextCombatEnergyAt(f.tables, f.state(), f.time()), f.time() + 399)
        f.advance(398)
        assert(!f.tick().some((p) => p.id === 10009), 'explicit carry cannot advance the natural deadline')
        f.advance(1)
        f.tick()
        assert.equal(sp(), 1)
        near(explicit(), 0.31)
        near(natural(), 0.000383)
        for (const param of ['9837213638', '9837213639', '9837213640'])
            f.hit({ owner: hero, cfg: 108001062, skill: 10800112, param })
        assert.equal(sp(), 2)
        near(explicit(), 0.24)

        // Current A=3 joins the SAME explicit pool, never the natural one.
        f.call('BattleInfoReduce', {
            base_time: String(f.time()),
            uint64_dic: [hero, '900001', '108001216'],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '1',
                        uniqueId: '2',
                        buff: {
                            cfg_id: 3,
                            attacker_id: '1',
                            executor_id: '1',
                            source_id: '1',
                            source_behavior_id: '12992903183',
                            from_type: 1,
                            from_params: 10800112,
                            begin_time: '0',
                            layer: 1,
                        },
                        verify_info: {
                            source_type: 1,
                            source_id: '1',
                            op_time: '0',
                            battle_index: ((BigInt(f.account) << 32n) + 10000n).toString(),
                        },
                    },
                },
            ],
        })
        assert.equal(sp(), 5)
        near(explicit(), 0.24)
        near(natural(), 0.000383)

        f.store.transact(f.account, 0, (state) => {
            state.player.heros_info.battle_infos.find((h) => h.hero_id === hero).sp = 99
            state.combat.energyRemainders[hero] = 800
            state.combat.energyNaturalRemainders[hero] = 900
        })
        f.advance(300)
        pulse()
        assert.equal(sp(), 100)
        assert.equal(natural(), 0)
        assert.equal(explicit(), 0, 'cap discards both excess fractions')

        f.store.transact(f.account, 0, (state) => {
            state.player.heros_info.battle_infos.find((h) => h.hero_id === hero).sp = 12
            state.combat.energyRemainders[hero] = 777
            delete state.combat.energyNaturalRemainders
        })
        pulse()
        assert.equal(sp(), 12, 'starting the new pool does not rewrite old visible balances')
        near(explicit(), 0.777, 'old mixed carry is retained without inventing its natural share')
        assert.equal(natural(), 0)
    } finally {
        f.close()
    }
})
