import test from 'node:test'
import assert from 'node:assert/strict'
import { setupHatchWorker } from './hatching-workers-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('current phantom card starts the captured star-only egg, seals its color across cancellation and claims a real special pet once', () => {
    const f = setupHatchWorker('hatch-card-special-current'),
        cardId = 1000091,
        originalEncode = f.protocol.encode
    try {
        const granted = f.grant([
                { itemtype: 14, itemid: 30004005, itemnum: 1 },
                { itemtype: 3, itemid: cardId, itemnum: 3 },
            ]),
            eggGuid = Number(granted.find((row) => row.itemtype === 14).guid)
        f.store.transact(f.session.id, 0, (s) => {
            // The current unstarted egg/affix checkpoint reported by UID17;
            // no hatch result or special pet is inserted into inventory.
            s.petEggs.find((row) => row.guid === eggGuid).egg_affix = [7]
        })
        f.call('SetEggCatchCard', { egg_guid: eggGuid, catch_card_id: cardId })
        const initialCards = f.amount(cardId),
            request = { build_guid: f.build().guid, egg_guid: eggGuid }
        f.call('HatchPetEgg', request)
        const first = f.jobs()[0],
            firstRecord = f.state().hatchCardReceipts[first.hatch_card.receipt_key],
            profile = firstRecord.appearance_plan.profiles[0]
        assert.equal(first.hatch_card_version, 2)
        assert.equal(first.hatch_card.item_id, cardId)
        assert.equal(f.amount(cardId), initialCards - 1)
        assert.equal(profile.pet_id, 500064)
        assert.equal(profile.selected_family, 'star')
        assert.equal(profile.options.length, 15)
        const assigned = f.raw()
        assert.throws(
            () => f.call('HatchPetEgg', request),
            (error) => error.code === ErrorCode.EggInHatch,
        )
        assert.deepEqual(f.raw(), assigned)
        f.call('ProductCancel', { guid: f.build().guid, product_guids: [first.guid] })
        assert.equal(f.amount(cardId), initialCards - 1, 'cancellation keeps the existing consumed-card contract')
        assert.equal(f.state().hatchCardReceipts[first.hatch_card.receipt_key].status, 'cancelled')
        assert.equal(f.state().hatchCardReceipts[first.hatch_card.receipt_key].appearance_plan, undefined)
        f.call('HatchPetEgg', request)
        const job = f.jobs()[0],
            accepted = f.state().hatchCardReceipts[job.hatch_card.receipt_key]
        assert.equal(f.amount(cardId), initialCards - 2)
        assert.deepEqual(
            accepted.appearance_plan,
            firstRecord.appearance_plan,
            'cancel/requeue cannot reroll the color',
        )
        // A previously accepted583 queue uses the published single-family
        // plan shape. It must still settle after installing the LOCAL model.
        const legacyPlan = {
            version: 1,
            model: 'table-guaranteed-single-family-v1',
            item_id: accepted.appearance_plan.item_id,
            source: accepted.appearance_plan.source,
            profiles: accepted.appearance_plan.profiles.map((row) => ({
                pet_id: row.pet_id,
                family: row.selected_family,
                selected_id: row.selected_id,
                options: row.options.map(({ id, weight }) => ({ id, weight })),
            })),
        }
        f.store.transact(f.session.id, 0, (s) => {
            s.hatchCardReceipts[job.hatch_card.receipt_key].appearance_plan = legacyPlan
        })
        for (const key of Object.keys(f.session)) delete f.session[key]
        f.call('EnterGame', { open_id: 'hatch-card-special-current', reconnect: true })
        assert.deepEqual(f.state().hatchCardReceipts[job.hatch_card.receipt_key].appearance_plan, legacyPlan)
        f.advance(job.start + job.seconds - f.now())
        const claim = { guid: f.build().guid, product_guids: [job.guid] },
            before = f.raw(),
            schema = f.protocol.byName.get('CSProtoProductFinish').rsp
        let intercepted = false
        f.protocol.encode = function (type, ...args) {
            if (type === schema) {
                intercepted = true
                throw Error('special-hatch-card-reward-codec')
            }
            return originalEncode.call(this, type, ...args)
        }
        assert.throws(() => f.call('ProductFinish', claim), /special-hatch-card-reward-codec/)
        assert(intercepted)
        assert.deepEqual(f.raw(), before)
        f.protocol.encode = originalEncode
        const count = f.state().pets.length,
            packets = f.call('ProductFinish', claim),
            reward = packets.find((p) => p.id === 6111).data.reward.rewards[0],
            pet = f.state().pets.find((row) => row.guid === reward.guid),
            receipt = f.state().hatchCardReceipts[job.hatch_card.receipt_key]
        assert.equal(pet.config_id, profile.pet_id)
        assert.equal(pet.catch_item, cardId)
        assert.equal(pet.color, 0)
        assert([4, 5].includes(pet.special))
        assert(profile.options.some((row) => row.id === pet.colorful))
        assert.equal(receipt.status, 'claimed')
        assert.equal(receipt.appearance_plan, undefined)
        assert.equal(receipt.appearance_model, legacyPlan.model)
        assert.equal(receipt.pet_guid, pet.guid)
        assert.deepEqual(receipt.appearance_result.after, {
            color: pet.color,
            colorful: pet.colorful,
            special: pet.special,
        })
        if (!receipt.appearance_result.kept_existing_star) assert.equal(pet.colorful, profile.selected_id)
        assert.equal(f.state().pets.length, count + 1)
        assert.equal(f.amount(cardId), initialCards - 2)
        const sync = packets.find((p) => p.id === 6517).data.pet_infos.pets.find((row) => row.guid === pet.guid)
        assert.equal(sync.colorful, pet.colorful)
        assert.equal(sync.special, pet.special)
        assert(packets.findIndex((p) => p.id === 6517) < packets.findIndex((p) => p.id === 6111))
        f.call('ProductFinish', claim)
        assert.equal(f.state().pets.length, count + 1)
        assert.equal(f.amount(cardId), initialCards - 2)
    } finally {
        f.protocol.encode = originalEncode
        f.close()
    }
})
