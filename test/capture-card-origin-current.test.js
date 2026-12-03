import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { catchCardDefinition } from '../src/pet-catch-policy.js'

test('current successful catch saves the actually paid card on the new pet before sync and preserves it on replay and login', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-card-origin-current-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'catch-card-origin-current',
        target = '216172782119884241',
        cardId = 1000002
    let f = petModelFixture(name, file)
    const state = () => f.state(),
        stock = () =>
            state()
                .player.sbag_infos.items.filter((r) => r.itemid === cardId)
                .reduce((n, r) => n + r.itemnum, 0),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        response = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id)),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert.equal(state().starterProfile.mode, 'normal')
        assert.equal(state().pets.length, 0)
        assert.equal(catchCardDefinition(f.tables, cardId).item.type, 410)
        // Independent admitted world checkpoint; no replay of the main quest.
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, cardId, 2]))
        const row = f.tables.find('worldmap_100', 6100433),
            manager = state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            [x, y, z] = row.position.split('|').map((v) => Math.round(Number(v) * 100))
        assert.equal(row.expandId, 5224)
        f.call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        f.call('GetCatchPetInfo', { tar_id: [target], day_weather: 0 })
        const preview = structuredClone(state().petCatchPreviews[target].profile),
            reservation = response(
                f.call('CatchPetCard', { is_create: true, item_id: cardId, client_param: '1' }),
                'CatchPetCard',
            ),
            request = { tar_id: target, item_id: cardId, catch_key: reservation.catch_key }
        assert.equal(stock(), 1)
        const before = state(),
            saved = disk(),
            encode = f.protocol.encode,
            catchType = f.protocol.byName.get('CSProtoCatchPet').rsp
        f.protocol.encode = function (type, data) {
            if (type === catchType) throw new Error('catch result codec failure')
            return encode.call(this, type, data)
        }
        assert.throws(() => f.call('CatchPet', request), /catch result codec failure/)
        f.protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const packets = f.call('CatchPet', request),
            caught = response(packets, 'CatchPet'),
            pet = state().pets.find((r) => r.guid === caught.guid),
            syncAt = packets.findIndex(
                (p) => p.id === 6517 && decode(p).pet_infos?.pets.some((r) => r.guid === pet.guid),
            ),
            ackAt = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id)
        assert.equal(pet.catch_item, cardId)
        assert(syncAt >= 0 && syncAt < ackAt)
        assert.equal(decode(packets[syncAt]).pet_infos.pets.find((r) => r.guid === pet.guid).catch_item, cardId)
        assert.deepEqual(pet.comprehension, preview.comprehension)
        assert.deepEqual(pet.gene_infos, preview.gene_infos)
        assert.equal(pet.config_id, preview.config_id)
        assert.equal(state().petCatchCards[reservation.catch_key].item_id, cardId)
        assert.equal(state().petCaptureResults[target].item_id, cardId)
        assert.equal(stock(), 1)
        const committed = structuredClone(pet)
        const repeated = response(f.call('CatchPet', request), 'CatchPet')
        assert.equal(repeated.guid, pet.guid)
        assert.equal(state().pets.length, 1)
        assert.equal(stock(), 1)
        assert.deepEqual(state().pets[0], committed)
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(
            state().pets.find((r) => r.guid === committed.guid),
            committed,
        )
        const loaded = f.entryPackets.find((p) => p.id === 6517)
        assert.equal(decode(loaded).pet_infos.pets.find((r) => r.guid === committed.guid).catch_item, cardId)
        assert.equal(response(f.call('CatchPet', request), 'CatchPet').guid, committed.guid)
        assert.equal(state().pets.length, 1)
        assert.equal(stock(), 1)
    } finally {
        f.store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
