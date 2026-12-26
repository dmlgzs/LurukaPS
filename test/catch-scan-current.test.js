import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('11031 ordinary scan carries only history and 10714 creates the first profile on success', () => {
    const f = petModelFixture('ordinary-wild-scan')
    const read = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, 1000001, 2]))
        // Ordinary world group from the 20261212034611 scan and successful capture.
        const target = '216172782118284057'
        const row = f.tables.find('worldmap_100', 4500249)
        const [x, y, z] = row.position.split('|').map((v) => Math.round(Number(v) * 100))
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1)
        const uuid = manager.groups.find((r) => r.id === manager.cur_group).control
        f.call('StateUpdate', { move_msg: { map_id: 100, move: [{ uuid, info: { pos: { x, y, z }, angle: 0 } }] } })
        f.call('TryCreateWorldObj', { objs: [target] })
        const scan = () =>
            f.call('GetCatchPetInfo', { tar_id: [target, target], reason: 1, pet_len_id: 0, day_weather: 4 })
        const before = structuredClone(f.store.load(f.session.id))
        const packets = scan()
        assert.deepEqual(
            packets.map((p) => p.id),
            [11030, 11031],
        )
        const result = read(packets, 11031)
        assert.equal(result.reason, 1)
        assert.deepEqual(result.pets, [{ uuid: target, gene_infos: [], comprehension: [], catch_pet_times: [] }])
        assert.deepEqual(read(scan(), 11031), result)
        assert.deepEqual(f.store.load(f.session.id), before)
        const first = read(f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }), 11223)
        f.game.rng = (max) => max - 1
        const failure = read(
            f.call('CatchPet', { tar_id: target, item_id: 1000001, catch_key: first.catch_key, day_weather: 4 }),
            10714,
        )
        assert.equal(failure.success, false)
        const afterFailure = read(scan(), 11031)
        assert.deepEqual(afterFailure.pets[0].catch_pet_times, [{ catch_color: 1, catch_times: 1, player_id: 0 }])
        f.call('CatchPetPlayOver', { tar_id: target, day_weather: 4 })
        f.game.rng = () => 0
        f.call('GMCommand', modelCommand('catchalways', []))
        const card = read(f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '2' }), 11223)
        const request = { tar_id: target, item_id: 1000001, catch_key: card.catch_key, day_weather: 4 }
        const caught = f.call('CatchPet', request)
        const rsp = read(caught, 10714)
        assert.equal(rsp.success, true)
        const pet = f.state().pets.find((r) => r.guid === rsp.guid)
        assert.equal(pet.config_id, 500035)
        assert.equal(pet.comprehension.length, 6)
        assert(pet.gene_infos.length > 0)
        assert.deepEqual(
            read(caught, 6517).pet_infos.pets.find((r) => r.guid === rsp.guid).comprehension,
            pet.comprehension,
        )
        assert.equal(read(f.call('CatchPet', request), 10714).guid, rsp.guid)
        assert.deepEqual(read(scan(), 11031), afterFailure)
        assert.equal(f.state().combat.catchHistory.targets[target].counts[1], 2)
        f.call('CatchPetPlayOver', { tar_id: target, day_weather: 4 })
        assert.deepEqual(read(scan(), 11031).pets, [])
        assert.equal(f.state().pets.filter((p) => p.guid === rsp.guid).length, 1)
    } finally {
        f.store.close()
    }
})
