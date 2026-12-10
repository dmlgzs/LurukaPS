import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'

test('11234/11061 carries current monster pack born markers without inventing buff UIDs or changing accepted HP', () => {
    const f = achievementFixture('world-aoi-born-elements-current')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const id = ((3n << 56n) | 4500037n).toString(),
            definition = enemyDefinition(f.tables, f.state(), id),
            expected = [
                ...new Set(
                    f.tables.find('enemy_pack', definition.pack_id).bornElement.split('|').filter(Boolean).map(Number),
                ),
            ],
            before = structuredClone(f.state().combat.elements),
            extract = (packets) =>
                packets
                    .filter((p) => p.id === f.protocol.byName.get('SCProtoObjAppearNtf').id)
                    .map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
                    .flatMap((r) => r.obj.obj_data)
                    .find((d) => d.cli_battle_data.unit_id === id).cli_battle_data,
            check = (value, hp) => {
                const markers = value.element_infos ?? []
                assert.deepEqual(
                    markers.map((e) => e.buff.cfg_id),
                    expected,
                )
                assert(markers.every((e) => e.op === 11 && e.tar_id === id && !e.uniqueId))
                assert.equal(value.fobj_base_data.hp, hp)
            }
        assert(expected.length > 0)
        check(extract(f.call('TryCreateWorldObj', { objs: [id] })), definition.max_hp)
        assert.deepEqual(
            f.state().combat.elements,
            before,
            'birth metadata is not an ordinary accepted element instance',
        )
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [f.state().player.heros_info.heros[0].guid, id],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
        })
        f.call('TryDeleteWorldObj', { u64s: [id] })
        check(extract(f.call('TryCreateWorldObj', { objs: [id] })), definition.max_hp - 1)
        assert.equal(f.state().combat.entities[id].hp, definition.max_hp - 1)
        assert.deepEqual(f.state().combat.elements, before)
    } finally {
        f.store.close()
    }
})
