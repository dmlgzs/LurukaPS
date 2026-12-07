import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import runtimePolicy from '../configs/production-work-policy.json' with { type: 'json' }
import { grantRewards } from '../src/rewards.js'
import { homeEmptyWorkValue } from '../src/home-empty-work-progress.js'
import { collectionPlan } from '../src/home-collection.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { creditManualPetSatiety } from '../src/production-work.js'
import { refreshHomeWorkState } from '../src/home-work-state.js'

function fixture(name, amount = 1) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-empty-work-')),
        f = productionWorkGameFixture(name, {
            file: path.join(dir, 'private.sqlite'),
            productionWorkPolicy: runtimePolicy,
        }),
        station = f.tables.get('home_building_homecollection')[0],
        build = 992527,
        pets = []
    const candidate = f.tables
        .get('pet_home_talent')
        .find(
            (row) =>
                String(row.laborType).split('|').includes(String(station.laborType)) &&
                f.tables.find('mount', row.id) &&
                petModelEligibility(f.tables, row.id).eligible,
        )
    assert(candidate)
    f.edit((s) => {
        // Owned models, zero satiety and labor qualification are explicit save
        // checkpoints. Real PetStationed creates all job clocks below.
        grantRewards(f.tables, s, [{ itemtype: 5, itemid: candidate.id, itemnum: amount }])
        for (const pet of s.pets.slice(-amount)) {
            pet.satiety_val = 0
            pet.labor_infos = String(station.laborType)
                .split('|')
                .map((r) => ({ labor_id: Number(r), labor_grade: 1 }))
            pets.push(pet.guid)
        }
        s.pets.find((p) => p.guid === pets[0]).roulette_pos = 1
        s.home.builds.push({
            guid: build,
            build_id: station.id,
            build_type: 24,
            status: 1,
            locate: { block_id: 101, anchor: 6750200, direction: 0 },
        })
    })
    return {
        ...f,
        get game() {
            return f.game
        },
        get store() {
            return f.store
        },
        get session() {
            return f.session
        },
        pets,
        build,
        station: (pet) => f.call('PetStationed', { pet_guid: pet, build_guid: build, build_type: 1 }),
        value: () => homeEmptyWorkValue(f.tables, f.state(), [15091, 24]),
        close: () => {
            f.close()
            assert.equal(path.dirname(dir), os.tmpdir())
            assert(path.basename(dir).startsWith('home-empty-work-'))
            fs.rmSync(dir, { recursive: true, force: true })
        },
    }
}

test('same empty home worker must work continuously24h including offline; food and other pets never merge, threshold rollback and claim persist', () => {
    const f = fixture('home-empty-work-current', 2),
        [a, b] = f.pets,
        encode = f.protocol.encode.bind(f.protocol),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert.equal(f.value(), 0)
        f.station(a)
        const firstStart = f.state().homeEmptyWorkProgress.active[a].start
        f.advance(12 * 3600, false)
        f.restart()
        assert.equal(
            f.state().homeEmptyWorkProgress.active[a].start,
            firstStart,
            'real offline collection keeps continuity',
        )
        assert.equal(f.value(), 0)
        const live = structuredClone(f.state()),
            fed = structuredClone(live)
        creditManualPetSatiety(
            fed,
            a,
            25,
            f.tables.find('pet_home_talent', fed.pets.find((p) => p.guid === a).config_id).satietyScore,
        )
        refreshHomeWorkState(f.tables, fed, f.now())
        assert.equal(
            fed.homeEmptyWorkProgress.active[a],
            undefined,
            'a real satiety credit invalidates an ongoing empty interval',
        )
        assert.deepEqual(f.state(), live, 'the isolated feed component does not change the live fixture')
        // The public food API addresses the Kibo wheel. Stop the home worker
        // before a separate valid idle-wheel feed; do not weaken that API gate.
        f.station(a)
        f.edit((s) => {
            s.pets.find((p) => p.guid === a).roulette_pos = 1
        })
        f.call('UseItem', { itemid: 9002901, num: 1, args: ['1', a] })
        assert(f.state().pets.find((p) => p.guid === a).satiety_val > 0)
        assert.equal(f.state().homeEmptyWorkProgress.active[a], undefined, 'real feeding interrupts the empty interval')
        f.station(b)
        f.advance(12 * 3600, false)
        f.restart()
        assert.equal(f.value(), 0, 'two different12h worker intervals do not make24h')
        f.station(b)
        f.edit((s) => {
            s.pets.find((p) => p.guid === a).satiety_val = 0
        })
        f.station(a)
        const start = f.state().homeEmptyWorkProgress.active[a].start
        f.advance(24 * 3600 - 1, false)
        f.restart()
        assert.equal(f.state().homeEmptyWorkProgress.active[a].start, start)
        assert.equal(f.value(), 0, 'one second below the configured24h is incomplete')
        f.advance(1, false)
        const before = structuredClone(f.state()),
            beforeSql = sql(),
            pending = structuredClone([...f.store.pending]),
            type = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = (kind, value) => {
            if (kind === type) {
                intercepted = true
                throw Error('empty-work-achievement-codec')
            }
            return encode(kind, value)
        }
        assert.throws(() => f.tick(), /empty-work-achievement-codec/)
        assert(intercepted)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), beforeSql)
        assert.deepEqual([...f.store.pending], pending)
        const packets = f.tick()
        assert(packets.some((r) => r.id === f.protocol.byName.get('CSProtoAchievementSync').id))
        assert.equal(f.value(), 24)
        assert.equal(f.state().homeEmptyWorkProgress.witness.pet, a)
        assert.equal(f.state().homeEmptyWorkProgress.maxSeconds, 24 * 3600)
        assert(f.state().achievements.entries[2060021].finishTime)
        assert.deepEqual(f.state().homeEmptyWorkProgress.active, {})
        const durable = JSON.parse(sql().state)
        assert.equal(durable.homeEmptyWorkProgress.maxSeconds, 24 * 3600)
        f.call('AchievementReward', { u32: 2060021 })
        assert.equal(f.state().achievements.entries[2060021].claimed, true)
        const once = structuredClone(f.state().homeEmptyWorkProgress)
        f.restart()
        assert.deepEqual(f.state().homeEmptyWorkProgress, once)
        assert.equal(f.state().achievements.entries[2060021].claimed, true)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})

test('offline collection reaching full storage ends empty work at the real production event instead of counting the whole offline gap', () => {
    const f = fixture('home-empty-work-offline-block'),
        pet = f.pets[0]
    try {
        f.station(pet)
        const start = f.state().homeEmptyWorkProgress.active[pet].start,
            firstDue = Math.min(...f.state().home.collectionProduction[f.build].clocks.map((r) => r.next))
        f.edit((s) => {
            const build = s.home.builds.find((r) => r.guid === f.build),
                plan = collectionPlan(f.tables, s, build)
            // A valid full warehouse checkpoint, not fabricated work or time.
            assert(plan.streams.length <= plan.slots)
            build.collect_build_data.items = plan.streams.map((stream, i) => ({
                item_id: stream.itemIds[0],
                item_type: stream.drop.itemType,
                source_product_id: stream.product,
                item_num: plan.stack * (i === 0 ? plan.slots - plan.streams.length + 1 : 1),
            }))
        })
        f.advance(48 * 3600, false)
        f.restart()
        assert.equal(f.state().home.collectionProduction[f.build].blocked, true)
        assert.equal(f.value(), 0)
        assert(f.state().homeEmptyWorkProgress.maxSeconds <= Math.ceil(firstDue - start))
        assert.equal(f.state().homeEmptyWorkProgress.active[pet], undefined)
        const stable = structuredClone(f.state().homeEmptyWorkProgress)
        f.restart()
        assert.deepEqual(f.state().homeEmptyWorkProgress, stable)
    } finally {
        f.close()
    }
})
