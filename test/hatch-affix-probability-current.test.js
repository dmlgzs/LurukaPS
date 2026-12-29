import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { createEggs } from '../src/eggs.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { eggSpeciesPools } from '../src/egg-pools.js'
import { validateHatchEffects, applyHatchEffects, hatchRandom, hatchGenerationVersion } from '../src/hatch-effects.js'
import {
    sealHatchAffixProbability,
    resolvedHatchAffixProbability,
    rollHatchAffixProbability,
} from '../src/hatch-affix-probability.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'

test('probability affixes retain independent zero/full odds, accepted parameters and the legacy generation boundary', () => {
    const f = { tables: new Tables(configuration().tables) }
    {
        const egg = { guid: 99, configid: 30004005, egg_affix: [7] },
            original = validateHatchEffects(f.tables, egg),
            seed = '0'.repeat(32),
            context = { state: { player: { basic_info: { id: 19 } } }, now: 1800000000 },
            full = { ...original, probabilities: original.probabilities.map((r) => ({ ...r, permyriad: 10000 })) },
            zero = { ...original, probabilities: original.probabilities.map((r) => ({ ...r, permyriad: 0 })) }
        assert.equal(original.probabilities[0].permyriad, 3000)
        assert.equal(rollHatchAffixProbability(seed, 7, 0).triggered, false)
        assert.equal(rollHatchAffixProbability(seed, 7, 10000).triggered, true)
        const saved = sealHatchAffixProbability(context, egg, full, seed),
            resolved = resolvedHatchAffixProbability(context.state, egg, zero, seed)
        assert.equal(resolved.star, true, 'a changed current value does not reroll accepted odds')
        assert.deepEqual(resolved.triggered, [7])
        assert.equal(saved.decisions[0].permyriad, 10000)
        const id = eggSpeciesPools(f.tables, egg.configid).groups[0].candidates[0].id,
            pet = { config_id: id }
        applyHatchEffects(f.tables, pet, resolved, hatchRandom(seed))
        assert([4, 5].includes(pet.special) && pet.colorful > 0)
        const other = { ...egg, guid: 100 }
        sealHatchAffixProbability(context, other, zero, seed)
        assert.equal(resolvedHatchAffixProbability(context.state, other, zero, seed).star, false)
        assert.equal(hatchGenerationVersion({ ...context.state }, 101, true), 2)
        assert.equal(hatchGenerationVersion({ ...context.state }, 101, true, true), 3)
        const old = { eggGenerationSeeds: { 99: seed }, eggGenerationVersions: { 99: 2 } }
        assert.equal(hatchGenerationVersion(old, 99, true, true), 2)
        assert.throws(() => validateHatchEffects(f.tables, egg, undefined, { probabilityEnabled: false }), {
            code: ErrorCode.FunctionClosed,
        })
        const corrupt = structuredClone(context.state)
        corrupt.eggAffixProbabilityPlans[99].decisions[0].triggered = false
        assert.throws(() => resolvedHatchAffixProbability(corrupt, egg, full, seed), { code: ErrorCode.GameConfig })
    }
})

test('current6506 probability hatch keeps its plan through cancel and cold login and publishes one6111 result atomically', () => {
    const name = 'hatch-probability-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-hatch-probability-')), 'private.sqlite')
    let f = petModelFixture(name, file),
        now = 1800000000,
        eggGuid,
        buildGuid
    f.game.clock = () => now
    const state = () => f.state(),
        jobs = () => state().home.productionJobs?.[buildGuid] ?? [],
        sql = () => savedRow(f.store, f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 40
            grantRewards(f.tables, s, [
                { itemtype: 13, itemid: 30231, itemnum: 1 },
                { itemtype: 3, itemid: 1000001, itemnum: 3 },
            ])
            const draws = [7000, 9000]
            eggGuid = createEggs(f.tables, s, 30004005, 1, () => draws.shift())[0].guid
        })
        assert.deepEqual(state().petEggs.find((e) => e.guid === eggGuid).egg_affix, [7])
        f.call('BuildLocate', {
            build_id: 30231,
            locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 },
        })
        buildGuid = state().home.builds.find((b) => b.build_id === 30231 && b.build_type === 12).guid
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        f.call('SetEggCatchCard', { egg_guid: eggGuid, catch_card_id: 1000001 })
        // Fixed seed vector: four accepted nonce1 words give affix7 roll1152.
        // Other ordinary factory draws retain their lower-bound choice.
        f.game.rng = (max) => (max === 0x100000000 ? 1 : 0)
        f.call('HatchPetEgg', { build_guid: buildGuid, egg_guid: eggGuid })
        assert.equal(state().eggGenerationVersions[eggGuid], 3)
        const accepted = structuredClone(state().eggAffixProbabilityPlans[eggGuid]),
            seed = state().eggGenerationSeeds[eggGuid],
            first = structuredClone(jobs()[0])
        assert.deepEqual(accepted.decisions[0], {
            id: 7,
            feature: 'star',
            permyriad: 3000,
            ...rollHatchAffixProbability(seed, 7, 3000),
        })
        assert.equal(accepted.decisions[0].triggered, true)
        assert.deepEqual(
            JSON.parse(sql().state).eggAffixProbabilityPlans[eggGuid],
            accepted,
            'accepted odds are durable before cancellation or collection',
        )
        f.call('ProductCancel', { guid: buildGuid, product_guids: [first.guid] })
        f.game.rng = (max) => max - 1
        f.call('HatchPetEgg', { build_guid: buildGuid, egg_guid: eggGuid })
        assert.equal(jobs()[0].petId, first.petId)
        assert.equal(state().eggGenerationSeeds[eggGuid], seed)
        assert.deepEqual(state().eggAffixProbabilityPlans[eggGuid], accepted)
        const job = structuredClone(jobs()[0])
        f.store.close()
        f = petModelFixture(name, file)
        now = job.start + job.seconds
        f.game.clock = () => now
        assert.deepEqual(state().eggAffixProbabilityPlans[eggGuid], accepted)
        const request = { guid: buildGuid, product_guids: [job.guid] },
            before = state(),
            disk = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoPetInfoSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === sync) throw Error('probability-hatch-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('ProductFinish', request), /probability-hatch-codec/)
            assert.deepEqual(state(), before)
            assert.deepEqual(sql(), disk)
            assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        } finally {
            f.protocol.encode = encode
        }
        const frames = f.call('ProductFinish', request),
            reply = f.protocol.byName.get('CSProtoProductFinish'),
            data = f.protocol.decode(reply.rsp, frames.find((p) => p.id === reply.id).payload),
            receipt = state().hatchReceipts[buildGuid + ':' + eggGuid],
            pet = state().pets.find((p) => p.guid === receipt.petGuid),
            hit = accepted.decisions[0].triggered
        assert.equal(reply.id, 6111)
        assert.deepEqual(receipt.affix_probability, accepted)
        assert.deepEqual(receipt.triggered, hit ? [7] : [])
        assert.deepEqual(data.triggered_affix_ids, hit ? [7] : [])
        assert.equal([4, 5].includes(pet.special), hit)
        const petSync = frames.findIndex((p) => p.id === f.protocol.byName.get('CSProtoPetInfoSync').id),
            acknowledgment = frames.findIndex((p) => p.id === reply.id),
            synced = f.protocol.decode(sync, frames[petSync].payload).pet_infos.pets.find((p) => p.guid === pet.guid)
        assert(petSync >= 0 && petSync < acknowledgment)
        assert.equal(synced.special, pet.special)
        assert.equal(synced.colorful, pet.colorful)
        assert.equal(state().eggAffixProbabilityPlans[eggGuid], undefined)
        const count = state().pets.length
        assert.throws(() => f.call('ProductFinish', request), { code: ErrorCode.PetEggNotInHatchQueue })
        assert.equal(state().pets.length, count)
        assert.deepEqual(state().hatchReceipts[buildGuid + ':' + eggGuid].affix_probability, accepted)
    } finally {
        f.store.close()
    }
})
