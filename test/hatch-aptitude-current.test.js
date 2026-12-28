import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { hatchEffects } from '../src/hatch-effects.js'
import { initialPetComprehension, repairPetComprehension } from '../src/pet-comprehension.js'
import {
    sealHatchAptitude,
    applyHatchAptitude,
    readAcceptedHatchAptitude,
    hatchAptitudeBirth,
    provenHatchAptitudePets,
} from '../src/hatch-aptitude.js'
import { permanentPetGuid } from '../src/pet-guid.js'
import { ErrorCode } from '../src/error-codes.js'
import { petModelFixture } from './pet-model-fixture.js'
import { createEggs } from '../src/eggs.js'
import { grantRewards } from '../src/rewards.js'
import { petGrade } from '../src/pets.js'
import { gridAnchor } from '../src/home-grid.js'

const score = (rows) => rows.reduce((sum, r) => sum + r.level, 0)
function legal(tables, rows) {
    assert.equal(rows.length, 6)
    assert(score(rows) >= 23 && score(rows) <= 29)
    for (const r of rows) {
        assert(r.level >= 3 && r.level <= 7)
        assert.equal(r.init_level, r.level)
        const config = tables.get('pet_talent_upgrade').find((v) => v.attrId === r.attr_id && v.level === r.level)
        assert(r.value >= config.InterA && r.value <= config.InterB)
    }
}
test('LOCAL aptitude model seals fifty-percent and guaranteed best-of draws within the actual builder domain', () => {
    const tables = new Tables(configuration().tables),
        c = { tables, now: 1800000000, state: { player: { basic_info: { id: 17 } } } },
        normal = initialPetComprehension(tables, 2001, () => 0, { enforceRange: true }),
        run = (id, seed, guid) => {
            const egg = { configid: 20004001, guid, egg_affix: [id] },
                definitions = hatchEffects(tables, egg).aptitudes,
                pet = { comprehension: structuredClone(normal), gene_infos: [{ gene_id: 42 }], special: 0 }
            sealHatchAptitude(c, egg, definitions, seed)
            const receipt = applyHatchAptitude(c, egg, definitions, seed, pet, 2001)
            legal(tables, pet.comprehension)
            assert.deepEqual(pet.gene_infos, [{ gene_id: 42 }])
            assert.equal(pet.special, 0)
            assert(receipt.after_score >= receipt.before_score)
            return { egg, definitions, pet, receipt }
        }
    const no = run(1, '0'.repeat(32), '1')
    assert.equal(no.receipt.roll, 8778)
    assert.equal(no.receipt.triggered, false)
    assert.equal(no.receipt.samples, 1)
    assert.deepEqual(no.pet.comprehension, normal)
    const yes = run(1, '2'.repeat(32), '2')
    assert.equal(yes.receipt.roll, 2827)
    assert.equal(yes.receipt.triggered, true)
    assert.equal(yes.receipt.samples, 2)
    const forced = run(2, '0'.repeat(32), '3')
    assert.equal(forced.receipt.permyriad, 10000, 'type2 effectvalue1=0 is not zero probability')
    assert.equal(forced.receipt.samples, 3)
    assert.equal(forced.receipt.before_score, 23)
    assert.equal(forced.receipt.after_score, 29)
    const changed = [{ ...yes.definitions[0], rate: 30000, permyriad: 0, offset: 1 }],
        saved = structuredClone(c.state.eggAptitudePlans['2'])
    assert.deepEqual(sealHatchAptitude(c, yes.egg, changed, '2'.repeat(32)), saved)
    const repeated = { comprehension: structuredClone(normal) }
    assert.deepEqual(applyHatchAptitude(c, yes.egg, changed, '2'.repeat(32), repeated, 2001), yes.receipt)
    assert.deepEqual(repeated.comprehension, yes.pet.comprehension)
    c.state.eggAptitudePlans['2'].decisions[0].roll++
    assert.throws(() => readAcceptedHatchAptitude(c, yes.egg, yes.definitions, '2'.repeat(32)), {
        code: ErrorCode.GameConfig,
    })
    const uniform = {
            guid: permanentPetGuid(17, 1),
            comprehension: normal.map((r) => ({ ...r, level: 3, init_level: 3, value: 100 })),
        },
        before = structuredClone(uniform)
    hatchAptitudeBirth(c, uniform, 2001)
    c.state.hatchReceipts = {}
    assert.equal(
        repairPetComprehension(tables, uniform, { trustedBirth: provenHatchAptitudePets(c.state).has(uniform.guid) }),
        false,
    )
    assert.deepEqual(uniform, before, 'proven initialization must not enter legacy uniform-value reroll')
})

const decode = (f, name, packets) => {
    const e = f.protocol.byName.get('CSProto' + name),
        p = packets.find((r) => r.id === e.id)
    assert(p, name)
    return f.protocol.decode(e.rsp, p.payload)
}
const snapshot = (f) => ({
    state: structuredClone(f.state()),
    sql: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
    pending: structuredClone([...f.store.pending]),
})
test('actual aptitude hatch preserves its accepted plan across cancel and cold login, rolls back codec failure and awards exactly one pet', () => {
    const name = 'aptitude-birth-hatch',
        file = join(mkdtempSync(join(tmpdir(), 'lurukaps-aptitude-')), 'private.sqlite')
    let f = petModelFixture(name, file),
        now = 1800000000,
        eggGuid,
        buildGuid,
        encode
    f.game.clock = () => now
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 40
            grantRewards(f.tables, s, [
                { itemtype: 13, itemid: 30231, itemnum: 1 },
                { itemtype: 3, itemid: 1000001, itemnum: 2 },
            ])
            const pairs = String(f.tables.find('pet_egg', 20004001).affixweight)
                .split('|')
                .map((v) => v.split('#').map(Number))
            let offset = 0
            for (const [id, w] of pairs) {
                if (id === 1) break
                offset += w
            }
            const draws = [7000, offset]
            eggGuid = createEggs(f.tables, s, 20004001, 1, () => draws.shift())[0].guid
            assert.deepEqual(s.petEggs.find((r) => r.guid === eggGuid).egg_affix, [1])
        })
        f.call('BuildLocate', {
            build_id: 30231,
            locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 },
        })
        buildGuid = f.state().home.builds.find((r) => r.build_id === 30231 && r.locate).guid
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        f.call('SetEggCatchCard', { egg_guid: eggGuid, catch_card_id: 1000001 })
        f.game.rng = (max) => (max === 0x100000000 ? 0x22222222 : 0)
        f.call('HatchPetEgg', { build_guid: buildGuid, egg_guid: eggGuid })
        let job = structuredClone(f.state().home.productionJobs[buildGuid][0])
        const plan = structuredClone(f.state().eggAptitudePlans[eggGuid]),
            seed = f.state().eggGenerationSeeds[eggGuid]
        assert.equal(plan.decisions[0].triggered, true)
        assert.equal(plan.decisions[0].candidates, 2)
        assert.equal(job.aptitude_version, 1)
        f.call('ProductCancel', { guid: buildGuid, product_guids: [job.guid] })
        assert.deepEqual(f.state().eggAptitudePlans[eggGuid], plan)
        f.store.close()
        f = petModelFixture(name, file)
        f.game.clock = () => now
        f.call('HatchPetEgg', { build_guid: buildGuid, egg_guid: eggGuid })
        assert.deepEqual(f.state().eggAptitudePlans[eggGuid], plan)
        assert.equal(f.state().eggGenerationSeeds[eggGuid], seed)
        job = structuredClone(f.state().home.productionJobs[buildGuid][0])
        now = job.start + job.seconds
        const request = { guid: buildGuid, product_guids: [job.guid] },
            before = snapshot(f),
            type = f.protocol.byName.get('CSProtoPetInfoSync').rsp
        let failedPet
        encode = f.protocol.encode.bind(f.protocol)
        f.protocol.encode = (packet, value) => {
            if (packet === type) {
                failedPet = structuredClone(value.pet_infos.pets.at(-1))
                throw Error('aptitude-hatch-codec')
            }
            return encode(packet, value)
        }
        assert.throws(() => f.call('ProductFinish', request), /aptitude-hatch-codec/)
        f.protocol.encode = encode
        assert(failedPet)
        assert.deepEqual(snapshot(f), before)
        const result = decode(f, 'ProductFinish', f.call('ProductFinish', request)),
            reward = result.reward.rewards.find((r) => r.itemtype === 5),
            pet = f.state().pets.find((r) => r.guid === reward.guid),
            receipt = f.state().hatchReceipts[buildGuid + ':' + eggGuid]
        legal(f.tables, pet.comprehension)
        assert.deepEqual(pet.comprehension, failedPet.comprehension)
        assert.equal(pet.feature, failedPet.feature)
        assert(f.tables.find('pet_hobby', pet.feature))
        assert.equal(pet.grade, petGrade(f.tables, pet))
        assert.equal(receipt.aptitude_affix.samples, 2)
        assert(receipt.triggered.includes(1))
        assert.deepEqual(receipt.aptitude_birth.comprehension, pet.comprehension)
        assert.deepEqual(f.state().hatchAptitudeOrigins[pet.guid], {
            version: 1,
            owner_id: f.state().player.basic_info.id,
            rule_id: 2001,
        })
        assert.equal(f.state().pets.length, before.state.pets.length + 1)
        assert.equal(f.state().eggAptitudePlans[eggGuid], undefined)
        const saved = structuredClone(pet.comprehension),
            count = f.state().pets.length
        f.call('ProductFinish', request)
        assert.equal(f.state().pets.length, count)
        // Simulate normal receipt eviction, never an asset or aptitude change.
        f.store.transact(f.session.id, 0, (s) => {
            delete s.hatchReceipts[buildGuid + ':' + eggGuid]
        })
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(f.state().pets.find((p) => p.guid === pet.guid).comprehension, saved)
    } finally {
        if (encode) f.protocol.encode = encode
        f.store.close()
    }
})
