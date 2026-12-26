import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'

test('published wild slot keeps its star color from preview through 6517 and capture receipt', () => {
    const f = petModelFixture('wild-slot-current'),
        objectId = 6101566,
        id = String((3n << 56n) | BigInt(objectId)),
        card = 1000001
    const read = (name, frames) => {
        const e = f.protocol.byName.get('CSProto' + name)
        return f.protocol.decode(e.rsp, frames.find((p) => p.id === e.id).payload)
    }
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, card, 1]))
        f.call('GMCommand', modelCommand('catchalways', []))
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1)
        const uuid = manager.groups.find((g) => g.id === manager.cur_group).control
        const [x, y, z] = f.tables
            .find('worldmap_100', objectId)
            .position.split('|')
            .map((n) => Math.round(Number(n) * 100))
        f.call('StateUpdate', { move_msg: { map_id: 100, move: [{ uuid, info: { pos: { x, y, z }, angle: 0 } }] } })
        f.call('TryCreateWorldObj', { objs: [id] })
        f.store.transact(f.session.id, 0, (s) => {
            const key = '100:' + objectId
            s.worldObjects[key] = {
                ...s.worldObjects[key],
                obj_id: objectId,
                active: true,
                complete: false,
                expand_data: {
                    battle_group: {
                        special_type: 4,
                        special_index: 0,
                        color: 0,
                        colorful: 1014,
                        world_indexes: [0],
                        monsters: [{}],
                    },
                },
            }
        })
        f.call('GetCatchPetInfo', { tar_id: [id], day_weather: 0 })
        const before = f.state().petCatchPreviews[id].profile
        assert.deepEqual([before.config_id, before.special, before.colorful], [500127, 4, 1014])
        const { catch_key } = read(
            'CatchPetCard',
            f.call('CatchPetCard', { is_create: true, item_id: card, client_param: '1' }),
        )
        const packets = f.call('CatchPet', { tar_id: id, item_id: card, catch_key, day_weather: 1 })
        const result = read('CatchPet', packets)
        assert.equal(result.success, true)
        const pet = read('PetInfoSync', packets).pet_infos.pets.find((p) => p.guid === result.guid)
        assert.deepEqual([pet.special, pet.colorful], [4, 1014])
        assert.equal(pet.original_type, 3)
        assert.equal(pet.suppress_lv, before.base_lv)
        assert.equal(pet.talent_grade, f.state().captureTalentProgress.captures[result.guid].talent_id)
        assert.equal(f.state().captureTalentProgress.captures[result.guid].appearance.colorful, 1014)
        assert.equal(f.state().wildDefeats, undefined)
    } finally {
        f.store.close()
    }
})

test('15046 uses the defeated slot before retirement and counts a mixed birth once in each class', () => {
    const f = petModelFixture('wild-defeat-current'),
        objectId = 6101566,
        id = String((3n << 56n) | BigInt(objectId))
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1)
        const uuid = manager.groups.find((g) => g.id === manager.cur_group).control
        const [x, y, z] = f.tables
            .find('worldmap_100', objectId)
            .position.split('|')
            .map((n) => Math.round(Number(n) * 100))
        f.call('StateUpdate', { move_msg: { map_id: 100, move: [{ uuid, info: { pos: { x, y, z }, angle: 0 } }] } })
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects['100:' + objectId] = {
                obj_id: objectId,
                active: true,
                complete: false,
                expand_data: {
                    battle_group: {
                        special_type: 5,
                        special_index: 0,
                        color: 0,
                        colorful: 1014,
                        world_indexes: [0],
                        monsters: [{}],
                    },
                },
            }
        })
        f.call('TryCreateWorldObj', { objs: [id] })
        const hit = {
            base_time: String(f.game.clock() * 1000),
            uint64_dic: [uuid, id],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -enemyDefinition(f.tables, f.state(), id).max_hp,
                        dmg_inc_id: 1,
                        verify_info: { op_time: '0' },
                    },
                },
            ],
        }
        const out = f.call('BattleInfoReduce', hit)
        assert.deepEqual(f.state().wildDefeats.counts, [0, 0, 1, 0, 1, 1])
        assert(out.some((packet) => packet.id === 9900))
        const entries = f.state().achievements.entries
        for (const key of [4020039, 4020040, 4020042]) assert(entries[key].finishTime > 0)
        assert(!entries[4020038]?.finishTime && !entries[4020041]?.finishTime)
        f.call('BattleInfoReduce', hit)
        assert.equal(f.state().wildDefeats.revision, 1)
        const due = f.state().worldEnemyRespawns.entries['100:' + objectId].due
        f.game.clock = () => due
        // This roll selects flash in the once column but star color in daily.
        f.game.rng = (n) => (n === 1000000 ? 999600 : 0)
        const refresh = f.call('WorldEcologyReset')
        const born = refresh
            .filter((p) => p.id === 9103)
            .map((p) => f.protocol.decode(f.protocol.byId.get(9103).rsp, p.payload))
            .find((packet) => packet.cmd === 38 && packet.map_info.objs.some((o) => o.obj_id === objectId))
        const current = born.map_info.objs.find((o) => o.obj_id === objectId).expand_data.battle_group
        assert.deepEqual([current.special_type, current.colorful], [2, 0])
        assert.equal(f.state().wildDefeats.revision, 1)
    } finally {
        f.store.close()
    }
})
