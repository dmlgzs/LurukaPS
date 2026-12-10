import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import {
    fundCurrentCombatActors,
    qualifyCurrentCombatWorld,
    currentFixedGroup,
} from './combat-normal-current-fixture.js'

test('ordinary10705 passive SP uses native ratios and front/back rates only in unpaused battle', () => {
    const f = materialServerFixture('combat-passive-sp-current')
    try {
        let ids, enemy
        const account = f.state().player.basic_info.id,
            sp = () => ids.map((id) => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === id).sp),
            pulse = () => f.call('BattleInfoReduce', { base_time: '1800000000000', battle_info: [] })
        f.store.transact(account, 0, (state) => {
            qualifyCurrentCombatWorld(f.tables, state)
            fundCurrentCombatActors(f.tables, state, { heroes: [108001] })
            ids = [
                state.player.heros_info.heros[0].guid,
                state.player.heros_info.heros.find((h) => h.conf_id === 108001).guid,
            ]
            const manager = state.player.group_mgrs.find((m) => m.type === 1),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.control = ids[0]
            group.heros = ids.map((hero_id) => ({ hero_id, pet_id: '0' }))
            for (const h of state.player.heros_info.battle_infos) if (ids.includes(h.hero_id)) h.sp = 0
            enemy = currentFixedGroup(f.tables, state).ids[0]
        })
        assert.equal(f.tables.get('battle_info').find((r) => r.attrVal === 110).isCalRatio, 1)
        // Real10705 property components, not a replacement table or fake SP
        // balance. Native force values are normalized by the table ratio:
        // front10000/10000=1 per second, back5000/10000=0.5 per second.
        f.call('BattleInfoReduce', {
            base_time: '1800000000000',
            battle_info: ids.map((_, index) => ({
                attr_change: {
                    uuid: ids[index],
                    attrButeInfos: [
                        [110, 10000],
                        [226, 5000],
                        [227, 0],
                    ].map(([attrId, value]) => ({ attrId, attr_values: [{ attr_type: 6, value }] })),
                },
            })),
        })
        f.advanceMs(10000)
        pulse()
        assert.deepEqual(sp(), [0, 0], 'out-of-battle reports cannot create passive energy')
        f.call('PlayerHatredIncSync', { inc: true, info: { id: String(account), target_obj_ids: [enemy] } })
        pulse()
        f.advanceMs(10000)
        pulse()
        assert.deepEqual(sp(), [10, 5], 'front and backup actors use distinct normalized recovery values')
        f.call('GamePause', { operate: true, game_time: '1800000020000' })
        f.advanceMs(20000)
        pulse()
        assert.deepEqual(sp(), [10, 5], 'paused battle does not regenerate')
        f.call('GamePause', { operate: false, game_time: '1800000040000' })
        pulse()
        assert.deepEqual(sp(), [10, 5], 'resume does not catch up paused time')
        f.advanceMs(10000)
        pulse()
        assert.deepEqual(sp(), [20, 10])
        f.call('PlayerHatredIncSync', { inc: false, info: { id: String(account), target_obj_ids: [enemy] } })
        pulse()
        f.advanceMs(20000)
        pulse()
        assert.deepEqual(sp(), [20, 10], 'standing idle after combat does not refill the party')
    } finally {
        f.close()
    }
})
