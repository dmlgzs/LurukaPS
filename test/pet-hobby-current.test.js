import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { createPetFromSpecimen, customizedPetData, petData } from '../src/pets.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'

test('new permanent hobby uses sparse configured IDs and survives preview, allocation and login', () => {
    const f = petModelFixture('hobby-current')
    try {
        const hobbies = f.tables.get('pet_hobby')
        let rolls = 0
        const hobbyRng = (limit) => {
            assert.equal(limit, hobbies.length)
            rolls++
            return limit - 1
        }
        const specimen = customizedPetData(f.tables, 5001341, '0', 0, { hobbyRng })
        assert.equal(specimen.feature, hobbies.at(-1).id)
        assert.notEqual(specimen.feature, hobbies.length)
        assert.equal(rolls, 1)
        petData(f.tables, 500001, '0', 0, 1001, undefined, { temporary: true, hobbyRng })
        assert.equal(rolls, 1)
        let oldGuid
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            const saved = createPetFromSpecimen(f.tables, s, specimen)
            assert.equal(saved.feature, specimen.feature)
            oldGuid = saved.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, 1000001, 1]))
        const target = '216172782118284057'
        const pos = f.tables
            .find('worldmap_100', 4500249)
            .position.split('|')
            .map((v) => Math.round(Number(v) * 100))
        const mgr = f.state().player.group_mgrs.find((m) => m.type === 1)
        const uuid = mgr.groups.find((g) => g.id === mgr.cur_group).control
        f.call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }] },
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        const detail = () => f.call('GetCatchPetInfo', { tar_id: [target], reason: 2, day_weather: 4 })
        detail()
        const preview = f.state().petCatchPreviews[target]
        const enemy = enemyDefinition(f.tables, f.state(), target)
        const band = f.tables.find('world_difficulty_drop', preview.gene_source.band_id)
        assert.equal(band.monsterType, f.tables.find('enemy', enemy.config_id).enemyType)
        assert(band.lowLevel <= enemy.level && enemy.level <= band.topLevel)
        assert.equal(preview.gene_source.rule_id, band.worldStarlinkDna)
        const feature = preview.profile.feature
        assert(f.tables.find('pet_hobby', feature))
        detail()
        assert.deepEqual(f.state().petCatchPreviews[target], preview)
        f.call('GMCommand', modelCommand('catchalways', []))
        const decode = (packets, id) =>
            f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
        const card = decode(f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }), 11223)
        const packets = f.call('CatchPet', {
            tar_id: target,
            item_id: 1000001,
            catch_key: card.catch_key,
            day_weather: 4,
        })
        const caught = decode(packets, 10714)
        assert(caught.success)
        const profile = (packets, guid) => decode(packets, 6517).pet_infos.pets.find((p) => p.guid === guid)
        assert.equal(profile(packets, caught.guid).feature, feature)
        const login = f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(profile(login, caught.guid).feature, feature)
        assert.equal(profile(login, oldGuid).feature, specimen.feature)
    } finally {
        f.store.close()
    }
})
