import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { petAbilityDecay } from '../src/pet-ability-decay.js'
import { ErrorCode } from '../src/error-codes.js'
import { addItems } from '../src/inventory.js'

test('current pet level gates growth and fruit use before payment and independently of captured level', () => {
    const f = petModelFixture('current-pet-decay')
    try {
        f.call('GMCommand', modelCommand('give', [5, 500002, 2]))
        // Use a real level event so system 510 opens before testing the separate suppression gate.
        const opened = f.call('GMCommand', modelCommand('level', [20]))
        assert(
            opened
                .filter((p) => p.id === 10600)
                .some((p) => f.protocol.decode(f.protocol.byId.get(10600).rsp, p.payload).unlock_id.includes(510)),
        )
        f.store.transact(f.session.id, 0, (s) => {
            addItems(
                s,
                [402000, 1700001, 1750001].map((itemid) => ({ itemid, itemnum: 1 })),
            )
            const pet = s.pets[0]
            pet.lv = 90
            pet.suppress_lv = 1
            pet.original_type = 3
        })
        f.call('GetRechargePopupData')
        const before = f.state(),
            [pet, other] = before.pets,
            pet_id = pet.guid
        const force = Number(before.player.attr_infos.attrs.find((r) => r.attr_id === 22).attr_val)
        const elite = { lv: force + 5, suppress_lv: 1, original_type: 2 }
        assert.equal(petAbilityDecay(f.tables, before, elite), 500)
        assert.equal(petAbilityDecay(f.tables, before, { ...elite, original_type: 1 }), 3000)
        assert.equal(petAbilityDecay(f.tables, before, { ...elite, original_type: 3, suppress_lv: 90 }), 0)
        const reject = (name, request, code) =>
            assert.throws(
                () => f.call(name, request),
                (error) => {
                    assert.equal(error.code, code, name + ' ' + error.message)
                    return true
                },
            )
        const feed = (item_id) => ({ pet_id, items: [{ item_id, item_num: 1 }] })
        reject('LvUpPet', feed(402000), ErrorCode.PetNotReachSuppressLv)
        reject('LvUpComprehension', feed(1700001), ErrorCode.PetNotReachSuppressLv)
        reject('UseGeneFruitReq', { pet_id, item_id: 1750001 }, ErrorCode.PetNotReachSuppressLv)
        reject('RankUpPet', { u64: pet_id }, ErrorCode.PetRankUpFail)
        reject('KiboStarLinkSoulUpdate', { u64: pet_id }, ErrorCode.PetSoulLevelCondition)
        reject(
            'KiboTrain',
            { type: 2, train_pet: pet_id, partner_train_pet: other.guid, choose_type: 7 },
            ErrorCode.PetPetTrainCantTrainId,
        )
        assert.deepEqual(f.state(), before)
    } finally {
        f.store.close()
    }
})
