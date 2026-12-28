import test from 'node:test'
import assert from 'node:assert/strict'
import { setupHatchWorker } from './hatching-workers-current-fixture.js'
import { applyHatchCardAppearance } from '../src/hatch-card-appearance.js'

test('LOCAL phantom card selects equal appearance families before their configured colors and delivers the mixed-model egg atomically', () => {
    const f = setupHatchWorker('hatch-card-mixed-current'),
        cardId = 1000091,
        eggGuid = f.eggIds[0],
        encode = f.protocol.encode
    try {
        f.grant([{ itemtype: 3, itemid: cardId, itemnum: 2 }])
        f.store.transact(f.session.id, 0, (s) => {
            const egg = s.petEggs.find((row) => row.guid === eggGuid)
            assert.equal(egg.configid, 20004001)
            // Current guaranteed-flash affix and a trusted current generation
            // seed checkpoint; do not manufacture a finished special pet.
            egg.egg_affix = [6]
            ;(s.eggGenerationSeeds ??= {})[eggGuid] = '0'.repeat(32)
            ;(s.eggGenerationVersions ??= {})[eggGuid] = 2
        })
        f.call('SetEggCatchCard', { egg_guid: eggGuid, catch_card_id: cardId })
        const stock = f.amount(cardId)
        f.call('HatchPetEgg', { build_guid: f.build().guid, egg_guid: eggGuid })
        const job = f.jobs()[0],
            accepted = f.state().hatchCardReceipts[job.hatch_card.receipt_key],
            plan = accepted.appearance_plan,
            profile = plan.profiles.find((row) => row.pet_id === job.petId)
        assert.equal(plan.origin, 'LOCAL')
        assert.equal(plan.policy_id, 'equal-supported-families-then-weighted-color-v1')
        assert.deepEqual(plan.source.family_weights, { star: 5000, variant: 5000 })
        assert.equal(profile.pet_id, 500023)
        assert.equal(profile.options.filter((row) => row.family === 'star').length, 15)
        assert.equal(profile.options.filter((row) => row.family === 'variant').length, 1)
        assert(profile.options.every((row) => row.weight === 50))
        assert.equal(profile.selected_family, 'variant', 'family choice is not biased by fifteen star colors')
        assert.equal(profile.selected_id, 1)
        assert.equal(f.amount(cardId), stock - 1)
        f.advance(job.start + job.seconds - f.now())
        const before = f.raw(),
            request = { guid: f.build().guid, product_guids: [job.guid] },
            response = f.protocol.byName.get('CSProtoProductFinish').rsp
        let intercepted = false
        f.protocol.encode = function (type, ...args) {
            if (type === response) {
                intercepted = true
                throw Error('mixed-card-claim-codec')
            }
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('ProductFinish', request), /mixed-card-claim-codec/)
        assert(intercepted)
        assert.deepEqual(f.raw(), before)
        f.protocol.encode = encode
        const count = f.state().pets.length,
            packets = f.call('ProductFinish', request),
            reward = packets.find((p) => p.id === 6111).data.reward.rewards[0],
            pet = f.state().pets.find((row) => row.guid === reward.guid),
            receipt = f.state().hatchCardReceipts[job.hatch_card.receipt_key]
        assert.equal(pet.config_id, 500023)
        assert.equal(pet.catch_item, cardId)
        assert.equal(pet.color, 1)
        assert.equal(pet.colorful, 0)
        assert.equal(pet.special, 3, 'card preserves guaranteed flash when choosing a variant')
        assert.equal(receipt.appearance_result.family, 'variant')
        assert.equal(receipt.appearance_plan, undefined)
        assert.equal(f.state().pets.length, count + 1)
        assert.equal(f.amount(cardId), stock - 1)
        assert(packets.findIndex((p) => p.id === 6517) < packets.findIndex((p) => p.id === 6111))
        f.call('ProductFinish', request)
        assert.equal(f.state().pets.length, count + 1)
        assert.equal(f.amount(cardId), stock - 1)
        const existingStar = { ...pet, color: 0, colorful: 1002, special: 5 },
            kept = applyHatchCardAppearance(f.tables, existingStar, plan)
        assert(kept.kept_existing_star)
        assert.equal(existingStar.special, 5)
        assert.equal(existingStar.colorful, 1002)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
