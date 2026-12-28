import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('current phantom capture card applies its sealed special appearance before publishing and is atomic and replay safe', () => {
    const f = petModelFixture('capture-card-special-current'),
        itemId = 1000091,
        target = '216172782119884241',
        state = () => f.state(),
        count = () =>
            state()
                .player.sbag_infos.items.filter((r) => r.itemid === itemId)
                .reduce((n, r) => n + r.itemnum, 0),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        response = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id)),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('GMCommand', modelCommand('give', [3, itemId, 3]))
        const source = f.tables.find('worldmap_100', 6100433),
            manager = state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            [x, y, z] = source.position.split('|').map((v) => Math.round(Number(v) * 100))
        f.call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        f.call('GetCatchPetInfo', { tar_id: [target], day_weather: 0 })
        const preview = structuredClone(state().petCatchPreviews[target].profile),
            beforeCount = count(),
            cancelled = response(
                f.call('CatchPetCard', { is_create: true, item_id: itemId, client_param: '1' }),
                'CatchPetCard',
            )
        assert.equal(count(), beforeCount - 1)
        f.call('CatchPetCard', { is_create: false, item_id: itemId, catch_key: cancelled.catch_key })
        f.call('CatchPetCard', { is_create: false, item_id: itemId, catch_key: cancelled.catch_key })
        assert.equal(count(), beforeCount)
        const reserved = response(
                f.call('CatchPetCard', { is_create: true, item_id: itemId, client_param: '2' }),
                'CatchPetCard',
            ),
            again = response(
                f.call('CatchPetCard', { is_create: true, item_id: itemId, client_param: '2' }),
                'CatchPetCard',
            )
        assert.equal(again.catch_key, reserved.catch_key)
        assert.equal(count(), beforeCount - 1)
        // A retained random-seed checkpoint, not a manually awarded pet/result.
        f.store.transact(f.session.id, 0, (s) => {
            s.petCatchCards[reserved.catch_key].appearance_seed = '0'.repeat(32)
        })
        const request = { tar_id: target, item_id: itemId, catch_key: reserved.catch_key },
            before = state(),
            saved = disk(),
            sequenceState = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            encode = f.protocol.encode,
            type = f.protocol.byName.get('CSProtoCatchPet').rsp
        try {
            f.protocol.encode = function (t, value) {
                if (t === type) throw Error('phantom-capture-codec')
                return encode.call(this, t, value)
            }
            assert.throws(() => f.call('CatchPet', request), /phantom-capture-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequenceState)
        const packets = f.call('CatchPet', request),
            result = response(packets, 'CatchPet'),
            pet = state().pets.find((r) => r.guid === result.guid),
            card = state().petCatchCards[reserved.catch_key],
            notice = packets.find((p) => p.id === 6517 && decode(p).pet_infos?.pets.some((r) => r.guid === pet.guid))
        assert(card.appearance_result, 'paid special capture card must not silently settle as an ordinary card')
        assert.equal(card.appearance_result.model, 'local-equal-families-weighted-color-v1')
        assert.equal(pet.catch_item, itemId)
        assert(pet.special >= 1 && pet.special <= 5)
        assert.deepEqual(pet.gene_infos, preview.gene_infos)
        assert.deepEqual(pet.comprehension, preview.comprehension)
        assert.deepEqual(card.appearance_result.after, {
            color: pet.color,
            colorful: pet.colorful,
            special: pet.special,
        })
        assert(
            notice &&
                packets.indexOf(notice) <
                    packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoCatchPet').id),
        )
        const captureAppearance = { version: 1, color: pet.color, colorful: pet.colorful, special: pet.special }
        assert.deepEqual(state().captureTalentProgress.captures[pet.guid].appearance, captureAppearance)
        const synced = decode(notice).pet_infos.pets.find((r) => r.guid === pet.guid)
        assert.equal(synced.special, pet.special)
        assert.equal(synced.color, pet.color)
        assert.equal(synced.colorful, pet.colorful)
        const committed = structuredClone(pet)
        assert.equal(response(f.call('CatchPet', request), 'CatchPet').guid, pet.guid)
        f.call('CatchPetCard', { is_create: false, item_id: itemId, catch_key: reserved.catch_key })
        assert.equal(count(), beforeCount - 1)
        assert.equal(state().pets.length, 1)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(
            state().pets.find((r) => r.guid === pet.guid),
            committed,
        )
        assert.equal(response(f.call('CatchPet', request), 'CatchPet').guid, pet.guid)
        assert.deepEqual(state().captureTalentProgress.captures[pet.guid].appearance, captureAppearance)
        assert.equal(count(), beforeCount - 1)
    } finally {
        f.store.close()
    }
})
