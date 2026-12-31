import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'

test('11234/11061 single-bar AOI carries phase0 base/max HP while keeping accepted wounds and avoiding extra10010', () => {
    const f = achievementFixture('world-aoi-base-hp-current')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const id = ((3n << 56n) | 4500037n).toString(),
            definition = enemyDefinition(f.tables, f.state(), id),
            decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
            appear = (packets) =>
                packets
                    .filter((p) => p.id === f.protocol.byName.get('SCProtoObjAppearNtf').id)
                    .map(decode)
                    .find((r) => r.obj.obj_data.some((d) => d.cli_battle_data.unit_id === id)),
            monster = (packets) =>
                appear(packets).obj.obj_data.find((d) => d.cli_battle_data.unit_id === id).cli_battle_data,
            check = (packets, hp) => {
                assert.equal(appear(packets).map_id, f.state().world.map_id)
                const value = monster(packets)
                assert.deepEqual(value.mon_base_data.info, {
                    uuid: id,
                    phase: 0,
                    base_hp: definition.max_hp,
                    extra_hp: 0,
                    max_hp: definition.max_hp,
                    from_id: '0',
                })
                assert.equal(value.fobj_base_data.hp, hp)
                assert(
                    !packets.some((p) => p.id === 10010),
                    'a normal single bar needs an AOI snapshot, not a phase-transition reset',
                )
            }
        assert(definition?.max_hp > 1 && !definition.hp_phases)
        check(f.call('TryCreateWorldObj', { objs: [id] }), definition.max_hp)
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [f.state().player.heros_info.heros[0].guid, id],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
        })
        assert.equal(f.state().combat.entities[id].hp, definition.max_hp - 1)
        f.call('TryDeleteWorldObj', { u64s: [id] })
        check(f.call('TryCreateWorldObj', { objs: [id] }), definition.max_hp - 1)
        assert.equal(f.state().combat.entities[id].hp, definition.max_hp - 1)
    } finally {
        f.store.close()
    }
})
