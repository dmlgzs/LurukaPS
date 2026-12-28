import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { petData, petGrade } from '../src/pets.js'
import { finalizeFlashBirthGenes, pendingFlashBirthGenes } from '../src/pet-flash-birth-genes.js'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { createEggs } from '../src/eggs.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import policy from '../configs/pet-birth-gene-policy.json' with { type: 'json' }

function assertFlash(tables, pet) {
    const genes = pet.gene_infos,
        marked = genes.find((r) => r.pos === pet.ur_pos)
    assert([2, 3, 5].includes(pet.special))
    assert(marked)
    assert.equal(tables.find('pet_dna', marked.gene_id).rarity, 6)
    assert.equal(tables.find('pet_dna', marked.gene_id).talentDnaType, 2)
    assert.equal(genes.filter((r) => tables.find('pet_dna', r.gene_id).rarity === 6).length, 1)
    assert(String(tables.find('pet', pet.config_id).specialDna).split('|').map(Number).includes(marked.gene_id))
    assert.equal(pet.grade, petGrade(tables, pet))
}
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

test('configured flash count replaces ordinary DNA within its count, marks existing UR without reroll and leaves ordinary star or fixed genomes untouched', () => {
    const t = new Tables(configuration().tables),
        pet = petData(t, 500023, '0', 0, 1001, () => 0),
        genes = structuredClone(pet.gene_infos),
        n = genes.length
    assert.equal(policy.systemGuarantee.enabled, false)
    assert.equal(Number(t.get('game').find((r) => r.title === 'PET_DNA_FLASH_NUM').value), 1)
    pet.special = 4
    assert.equal(finalizeFlashBirthGenes(t, pet), null, 'ordinary star colors alone do not mean flash')
    assert.deepEqual(pet.gene_infos, genes)
    pet.special = 2
    assert(pendingFlashBirthGenes(t, pet))
    const receipt = finalizeFlashBirthGenes(t, pet, { rng: () => 0 })
    pet.grade = petGrade(t, pet)
    assert.equal(receipt.replaced, true)
    assert.equal(pet.gene_infos.length, n)
    assert.deepEqual(pet.gene_infos[0], genes[0], 'innate slot is never replaced')
    assertFlash(t, pet)
    assert.equal(pendingFlashBirthGenes(t, pet), false)
    const fixed = structuredClone(pet),
        before = structuredClone(fixed)
    delete fixed.ur_pos
    const fixedGenes = structuredClone(fixed.gene_infos)
    finalizeFlashBirthGenes(t, fixed, {
        fixed: true,
        rng: () => {
            throw Error('existing fixed UR must not reroll')
        },
    })
    assert.deepEqual(fixed.gene_infos, fixedGenes)
    assert.equal(fixed.ur_pos, before.ur_pos)
    finalizeFlashBirthGenes(t, pet, {
        rng: () => {
            throw Error('birth guarantee must be idempotent')
        },
    })
    assert.deepEqual(pet, before)
})

test('new GM flash-star and a confirmed flash catch preview publish protected genes atomically without repairing existing owned pets', () => {
    const f = petModelFixture('flash-birth-gm-and-catch'),
        encode = f.protocol.encode.bind(f.protocol),
        gm = (...args) => f.call('GMCommand', modelCommand('give', args)),
        id = ((3n << 56n) | 200940n).toString(),
        scan = () =>
            decode(
                f,
                'SyncCatchPetInfo',
                f.call('GetCatchPetInfo', { tar_id: [id], day_weather: 1, reason: 1, pet_len_id: 7 }),
            ).pets[0]
    try {
        const before = snapshot(f),
            type = f.protocol.byName.get('CSProtoGMCommandsSync').rsp
        f.protocol.encode = (name, value) => {
            if (name === type) throw Error('flash-birth-gm-codec')
            return encode(name, value)
        }
        assert.throws(() => gm(5, 500023, 1, 5), /flash-birth-gm-codec/)
        f.protocol.encode = encode
        assert.deepEqual(snapshot(f), before)
        const frames = gm(5, 500023, 1, 5),
            pet = f.state().pets.at(-1)
        assertFlash(f.tables, pet)
        assert.equal(pet.special, 5)
        const wired = decode(f, 'PetInfoSync', frames).pet_infos.pets.find((r) => r.guid === pet.guid)
        assert.equal(wired.ur_pos, pet.ur_pos)
        assert(pet.gene_infos.every((g) => g.gene_lv === 1))
        assert.deepEqual(
            wired.gene_infos,
            pet.gene_infos.map((g) => ({ ...g, gene_lv: 0 })),
        )
        const old = petData(f.tables, 500022, '0', 0, 1001, () => 0),
            legacyGuid = f.owned(500022).guid
        f.store.transact(f.session.id, 0, (s) => {
            const legacy = s.pets.find((r) => r.guid === legacyGuid)
            legacy.special = 2
            legacy.gene_infos = old.gene_infos
            legacy.ur_pos = 0
            legacy.grade = petGrade(f.tables, legacy)
            qualifyCurrentCombatWorld(f.tables, s)
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const m = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = m.groups.find((r) => r.id === m.cur_group).control,
            pos = f.tables
                .find('worldmap_100', 200940)
                .position.split('|')
                .map((v) => Math.round(Number(v) * 100))
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [id] })
        scan()
        // Confirmed unowned flash-preview checkpoint; no natural appearance
        // refresh probability or live monster rendering is fabricated here.
        f.store.transact(f.session.id, 0, (s) => {
            s.petCatchPreviews[id].profile.special = 2
        })
        const peek = scan(),
            profile = f.state().petCatchPreviews[id].profile
        assertFlash(f.tables, profile)
        assert.deepEqual(scan(), peek)
        f.call('GMCommand', modelCommand('catchalways', []))
        gm(3, 1000001, 1)
        const key = decode(
                f,
                'CatchPetCard',
                f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }),
            ).catch_key,
            result = decode(
                f,
                'CatchPet',
                f.call('CatchPet', { tar_id: id, item_id: 1000001, catch_key: key, day_weather: 1 }),
            ),
            caught = f.state().pets.find((r) => r.guid === result.guid)
        assert.equal(result.success, true)
        assertFlash(f.tables, caught)
        assert.deepEqual(caught.gene_infos, peek.gene_infos)
        assert.equal(caught.ur_pos, profile.ur_pos)
        f.call('EnterGame', { open_id: 'flash-birth-gm-and-catch' }, {})
        assert.deepEqual(f.state().pets.find((r) => r.guid === legacyGuid).gene_infos, old.gene_infos)
        assert.equal(
            f.state().pets.find((r) => r.guid === legacyGuid).ur_pos,
            0,
            'old owned data is not silently repaired',
        )
        assertFlash(
            f.tables,
            f.state().pets.find((r) => r.guid === caught.guid),
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})

test('actual forced-flash hatch uses a separate seeded guarantee, survives reply rollback and claims only one protected specimen', () => {
    const f = petModelFixture('flash-birth-hatch'),
        encode = f.protocol.encode.bind(f.protocol)
    let now = 1800000000,
        eggGuid,
        buildGuid
    f.game.clock = () => now
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 40
            grantRewards(f.tables, s, [
                { itemtype: 13, itemid: 30231, itemnum: 1 },
                { itemtype: 3, itemid: 1000001, itemnum: 2 },
            ])
            const row = f.tables.find('pet_egg', 20004001),
                pairs = String(row.affixweight)
                    .split('|')
                    .map((v) => v.split('#').map(Number))
            let offset = 0
            for (const [id, w] of pairs) {
                if (id === 6) break
                offset += w
            }
            const draws = [7000, offset]
            eggGuid = createEggs(f.tables, s, 20004001, 1, () => draws.shift())[0].guid
            assert.deepEqual(s.petEggs.find((r) => r.guid === eggGuid).egg_affix, [6])
        })
        f.call('BuildLocate', {
            build_id: 30231,
            locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 },
        })
        buildGuid = f.state().home.builds.find((r) => r.build_id === 30231 && r.locate).guid
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        f.call('SetEggCatchCard', { egg_guid: eggGuid, catch_card_id: 1000001 })
        f.call('HatchPetEgg', { build_guid: buildGuid, egg_guid: eggGuid })
        const job = structuredClone(f.state().home.productionJobs[buildGuid][0])
        now = job.start + job.seconds
        const request = { guid: buildGuid, product_guids: [job.guid] },
            before = snapshot(f),
            type = f.protocol.byName.get('CSProtoPetInfoSync').rsp
        let failedGenes
        f.protocol.encode = (name, value) => {
            if (name === type) {
                failedGenes = structuredClone(
                    value.pet_infos.pets.find((r) => [2, 3, 5].includes(r.special))?.gene_infos,
                )
                throw Error('flash-birth-hatch-codec')
            }
            return encode(name, value)
        }
        assert.throws(() => f.call('ProductFinish', request), /flash-birth-hatch-codec/)
        f.protocol.encode = encode
        assert(failedGenes)
        assert.deepEqual(snapshot(f), before)
        const frames = f.call('ProductFinish', request),
            result = decode(f, 'ProductFinish', frames),
            reward = result.reward.rewards.find((r) => r.itemtype === 5),
            pet = f.state().pets.find((r) => r.guid === reward.guid)
        assertFlash(f.tables, pet)
        assert.deepEqual(pet.gene_infos, failedGenes, 'new guarantee draw is deterministic on the sealed hatch seed')
        assert.equal(f.state().hatchReceipts[buildGuid + ':' + eggGuid].flash_genes.position, pet.ur_pos)
        assert.equal(f.state().hatchReceipts[buildGuid + ':' + eggGuid].flash_genes.replaced, true)
        const once = f.state().pets.length
        f.call('ProductFinish', request)
        assert.equal(f.state().pets.length, once)
        const genes = structuredClone(pet.gene_infos),
            marker = pet.ur_pos
        f.call('EnterGame', { open_id: 'flash-birth-hatch' }, {})
        const saved = f.state().pets.find((r) => r.guid === pet.guid)
        assert.deepEqual(saved.gene_infos, genes)
        assert.equal(saved.ur_pos, marker)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
