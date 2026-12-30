import test from 'node:test'
import assert from 'node:assert/strict'
import { productionWorkGameFixture, giveProductionWorker } from './production-work-game-fixture.js'
import { completed } from '../src/production.js'
import { householdChecks, productionIdle } from '../src/household-memo.js'
import { configuration } from '../src/config.js'
import { workCompare } from '../src/production-work-fractions.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { savedRow } from './helpers/committed-player.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'

test('ordinary production uses the quiet clock before deadlines and after completion without losing fees or rewards', () => {
    let initialWorker
    const run = (verify) => {
        const f = productionWorkGameFixture('work-quiet-ordinary', {
            layoutVersion: 5,
            satiety: 50,
            laborGrade: 20,
            productionWorkPolicy: configuration().productionWorkPolicy,
        })
        const baseline = householdChecks.verify
        const calls = [],
            events = []
        const original = f.game.reviewProduction
        f.game.reviewProduction = function (...args) {
            calls.push(args[2])
            return original.apply(this, args)
        }
        const send = () => {
            const packets = f.call('GamePause', { operate: 1, game_time: String(f.now() * 1000) })
            const s = f.state()
            events.push({
                packets: packets.map((p) => [p.id, Buffer.from(p.payload).toString('hex')]),
                ledger: s.home.productionWork,
                queue: s.home.productionJobs,
                satiety: f.pet().satiety_val,
            })
        }
        try {
            householdChecks.verify = verify
            // Use the same rolled worker on both passes. The longer group-20
            // recipe leaves time for a fractional advance between wake-ups.
            initialWorker ??= structuredClone(f.pet())
            f.edit((state) => {
                const i = state.pets.findIndex((p) => p.guid === f.workerGuid)
                state.pets[i] = structuredClone(initialWorker)
                state.home.builds.find((b) => b.guid === 1).build_id = 20231
                state.home.technology.levels[11030] = { level: 1, lastTime: 0 }
                grantRewards(f.tables, state, [{ itemtype: 3, itemid: 300001, itemnum: 6 }])
            })
            f.call('ProductStart', { build_guid: 1, product_id: 302002, count: 2 })
            send()
            calls.length = 0
            send()
            if (!verify) assert.equal(calls.length, 0)
            const deadline = f.state().home.productionWork.nextAt
            assert.equal(productionIdle(f.state(), deadline), false)
            f.advance(1, false)
            send()
            assert(calls.includes('settle'))
            send()
            const prior = f.state().home.productionWork.jobs[f.job().workEpoch].progress
            calls.length = 0
            f.advance(2, false)
            send()
            assert(workCompare(f.state().home.productionWork.jobs[f.job().workEpoch].progress, prior) > 0)
            if (!verify) assert.equal(calls.length, 0)
            f.advance(25, false)
            send()
            assert.equal(f.job().reportedDone, 2)
            assert.equal(f.job().bonusThrough, 2)
            assert.equal(f.pet().satiety_val, 48)
            send()
            calls.length = 0
            f.advance(2, false)
            send()
            if (!verify) assert.equal(calls.length, 0)
            f.call('ProductFinish', { guid: 1, is_all: true })
            assert.equal(f.bag(350001), 2)
            assert.equal(f.state().home.productionJobs[1].length, 0)
            return events
        } finally {
            householdChecks.verify = baseline
            f.close()
        }
    }
    assert.deepEqual(run(false), run(true))
})

test('a production grade outside the current efficiency table does not block login or replace the saved profile', (t) => {
    const name = 'unlisted-production-labor'
    const f = productionWorkGameFixture(name, { satiety: 100, layoutVersion: 5 })
    t.after(() => f.store.close())
    f.start(2)
    const grade = Math.max(...f.tables.get('home_labor_efficiency').map((row) => row.id)) + 1
    f.edit((s) => {
        const pet = s.pets.find((p) => p.guid === f.workerGuid)
        for (const row of pet.labor_infos) row.labor_grade = grade
    })
    f.advance(2, false)
    const login = f.game.dispatch({}, f.frame('EnterGame', { open_id: name }))
    assert(login.some((p) => p.id === 6102))
    assert(f.pet().labor_infos.every((row) => row.labor_grade === grade))
    assert.equal(f.pet().satiety_val, 100)
    assert.equal(f.state().home.productionWork.jobs[f.job().workEpoch].worker, '0')
    assert.equal(f.job().workProjection.total_finish_time, f.now() + 4)
})
test('legacy zero-grade production assistance keeps partial work and stops charging on login', (t) => {
    const name = 'stale-production-grade'
    const f = productionWorkGameFixture(name, { satiety: 100, layoutVersion: 5 })
    t.after(() => f.store.close())
    const start = f.now()
    f.start(2)
    assert.equal(f.job().seconds, 2)
    f.advance(1)
    const spent = () => f.state().home.productionWork.stats.spent
    assert.equal(workCompare(spent(), { n: '1', d: '2' }), 0)
    const before = f.pet().satiety_val
    f.edit((s) => {
        const pet = s.pets.find((row) => row.guid === f.workerGuid)
        pet.labor_infos = pet.labor_infos.map((info) => ({ ...info, labor_grade: 0 }))
        s.petRevision++
    })
    f.advance(1, false)
    const session = {}
    const call = (op, body) => f.game.dispatch(session, f.frame(op, body))
    assert(call('EnterGame', { open_id: name }).some((p) => p.id === 6102))
    const entry = f.state().home.productionWork.jobs[f.job().workEpoch]
    assert.equal(entry.worker, '0')
    assert.equal(entry.seconds, 3)
    assert.equal(f.job().workProjection.total_finish_time, start + 6)
    assert.equal(f.pet().satiety_val, before)
    assert.equal(workCompare(spent(), { n: '1', d: '2' }), 0)
    f.advance(4, false)
    call('ProductFinish', { guid: 1, is_all: true })
    assert.equal(f.bag(350000), 2)
    assert.equal(workCompare(spent(), { n: '1', d: '2' }), 0)
})
test('worker tick projects only the changed 6517 profile before encoding and leaves other pets intact', () => {
    const f = productionWorkGameFixture('worker-tick-profile', { layoutVersion: 5, satiety: 10 })
    try {
        f.edit((s) => createPets(f.tables, s, 500001, 5))
        f.start(3)
        const others = () => f.state().pets.filter((p) => p.guid !== f.workerGuid)
        const before = structuredClone(others())
        assert.equal(before.length, 5)
        const raw = [],
            packet = f.game.packet.bind(f.game)
        f.game.packet = function (name, value, ...args) {
            if (name === 'CSProtoPetInfoSync') raw.push(value.pet_infos.pets.map((p) => p.guid))
            return packet(name, value, ...args)
        }
        const out = f.advance(f.job().seconds)
        assert.deepEqual(raw, [[f.workerGuid]])
        const pets = f.protocol.decode(f.protocol.byId.get(6517).rsp, out.find((p) => p.id === 6517).payload).pet_infos
            .pets
        assert.deepEqual(
            pets.map((p) => p.guid),
            [f.workerGuid],
        )
        assert.equal(pets[0].satiety_val, f.pet().satiety_val)
        assert.deepEqual(others(), before)
        assert(!f.tick().some((p) => p.id === 6517))
    } finally {
        f.close()
    }
})

function otherWorker(f, buildId, satiety) {
    let guid
    f.edit((state) => {
        giveProductionWorker(f.tables, state, buildId)
        const station = f.tables.find('home_building_production', buildId),
            types = String(station.laborType).split('|').map(Number),
            sizes = String(station.petSize).split('|').map(Number),
            pet = state.pets.find(
                (row) =>
                    row.guid !== f.workerGuid &&
                    (!row.hero_id || row.hero_id === '0') &&
                    !row.work_status &&
                    petModelEligibility(f.tables, row.config_id).eligible &&
                    sizes.includes(f.tables.find('pet_home_talent', row.config_id)?.sizeType) &&
                    row.labor_infos?.some((entry) => types.includes(entry.labor_id)),
            )
        assert(pet, 'A second genuinely eligible owned worker exists in the current roster')
        guid = pet.guid
        Object.assign(pet, { satiety_val: satiety, talent_id: [] })
        pet.labor_infos = pet.labor_infos.map((entry) =>
            types.includes(entry.labor_id) ? { ...entry, labor_grade: 1 } : entry,
        )
    })
    return guid
}

test('experimental meal movement clears the wire table without pausing real production', () => {
    const f = productionWorkGameFixture('work-meal-animation', { satiety: 0 })
    try {
        f.game.mealAnimation = { enabled: true, displaySeconds: 15 }
        f.start(2)
        const links = (packets) =>
            packets
                .filter((p) => p.id === 6517)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).pet_infos.pets)
                .filter((p) => p.guid === f.workerGuid)
                .map((p) => p.canteen_id ?? 0)
        const fed = f.addFood()
        assert.equal(links(fed).at(-1), 992951)
        assert.equal(f.pet().canteen_id ?? 0, 0)
        assert(!f.pet().work_pause)
        assert.equal(links(f.advance(15)).at(-1), 0)
        assert.equal(f.canteen().food_value, 0)
    } finally {
        f.close()
    }
})
test('real Game work pauses without food, consumes a whole deposited dish and resumes only future work before a real claim', () => {
    const f = productionWorkGameFixture('work-game-pause-resume')
    try {
        f.start(5)
        const seconds = f.job().seconds
        f.advance(2 * seconds)
        assert.equal(completed(f.job(), f.now()), 2)
        assert.equal(f.pet().satiety_val, 0)
        assert.equal(f.pet().work_pause, true)
        assert.equal(f.pet().work_status, 2)
        assert.equal(f.pet().work_build, 1)
        const paused = structuredClone(f.state().home.productionWork)
        f.advance(100)
        assert.equal(completed(f.job(), f.now()), 2)
        assert.deepEqual(f.state().home.productionWork, paused)
        const foodScore = f.tables.find('food', 9002901).satietyScore
        const fed = f.addFood()
        const notices = fed.filter((p) => p.id === 6551)
        assert.equal(notices.length, 1)
        assert.deepEqual(f.protocol.decode('cs.SCPetEatFinish', notices[0].payload), {
            pet_guid: f.pet().guid,
            food_id: 9002901,
        })
        for (const id of [6102, 6517])
            assert(
                fed.findIndex((p) => p.id === id) >= 0 && fed.findIndex((p) => p.id === id) < fed.indexOf(notices[0]),
            )
        assert.equal(f.pet().work_pause, false)
        assert.equal(completed(f.job(), f.now()), 2)
        assert.equal(f.pet().satiety_val, foodScore)
        assert.equal(f.canteen().food_value, 0)
        assert.deepEqual(f.canteen().foods, [])
        assert.deepEqual(f.canteen().food_extra_ids, [77])
        assert.deepEqual(f.canteen().food_extra_values, [88])
        f.advance(3 * f.job().seconds)
        assert.equal(completed(f.job(), f.now()), 5)
        assert.equal(f.pet().satiety_val, foodScore - 3)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert.equal(f.bag(350000), 5)
        assert.equal(f.bag(300000), 985)
        assert.equal(f.bag(9002901), 99)
        assert.equal(f.state().home.productionJobs[1].length, 0)
    } finally {
        f.close()
    }
})

test('Game food recovery, fee/progress and inventory stay atomic with pending state under HomeSync, pet codec and SQLite failures', () => {
    const f = productionWorkGameFixture('work-game-food-atomic', { satiety: 0 })
    try {
        f.start(2)
        f.advance(20)
        f.store.transact(
            f.session.id,
            0,
            (state) => {
                state.workCandidateMarker = 'pending'
            },
            { defer: true },
        )
        const before = structuredClone(f.state()),
            pending = f.store.pending.get(f.session.id),
            sql = () => savedRow(f.store, f.session.id),
            saved = sql(),
            encode = f.protocol.encode.bind(f.protocol)
        for (const type of ['SCHomeSync', 'SCPetInfoSync', 'SCPetEatFinish', 'ProtoNullRsp']) {
            f.protocol.encode = (name, value) => {
                if (name.split('.').at(-1) === type) throw Error('work-candidate-codec-' + type)
                return encode(name, value)
            }
            assert.throws(() => f.addFood(), new RegExp('work-candidate-codec-' + type))
            assert.deepEqual(f.state(), before)
            assert.strictEqual(f.store.pending.get(f.session.id), pending)
            assert.deepEqual(sql(), saved)
        }
        f.protocol.encode = encode
        f.store.db.exec(
            "CREATE TEMP TRIGGER reject_work_food BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'work-candidate-sql'); END",
        )
        assert.throws(() => f.addFood(), /work-candidate-sql/)
        assert.deepEqual(f.state(), before)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(sql(), saved)
        f.store.db.exec('DROP TRIGGER reject_work_food')
        f.addFood()
        assert.equal(f.bag(9002901), 99)
        assert.equal(f.pet().work_pause, false)
        assert.equal(completed(f.job(), f.now()), 0)
    } finally {
        f.close()
    }
})

test('6532 removes the worker speed bonus from all waiting production rows without billing them', () => {
    const f = productionWorkGameFixture('production-queue-quote', { satiety: 60, layoutVersion: 5 })
    try {
        f.start(2)
        f.start(3)
        const queue = () => f.state().home.builds.find((b) => b.guid === 1).product
        const start = f.now()
        assert.deepEqual(
            queue().map((p) => p.total_finish_time - start),
            [4, 10],
        )
        f.advance(1)
        const packets = f.call('PetStationed', { build_guid: 1, build_type: 1, pet_guid: '0', out_hub: true })
        const build = packets
            .filter((p) => p.id === 6102)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).home_builds)
            .find((b) => b.guid === 1)
        assert.deepEqual(
            build.product.map((p) => p.total_finish_time - start),
            [6, 15],
        )
        assert.equal(workCompare(f.state().home.productionWork.stats.spent, { n: '1', d: '2' }), 0)
        f.advance(14)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert.equal(f.bag(350000), 5)
        assert.equal(workCompare(f.state().home.productionWork.stats.spent, { n: '1', d: '2' }), 0)
    } finally {
        f.close()
    }
})
test('actual half-unit worker replacement apportions the fee and cancellation refunds only unfinished materials', () => {
    const f = productionWorkGameFixture('work-game-worker-cut', { satiety: 60 })
    try {
        const buildId = f.state().home.builds.find((build) => build.guid === 1).build_id,
            next = otherWorker(f, buildId, 60)
        f.start(3)
        assert.equal(f.job().seconds, 2)
        f.advance(1)
        assert.equal(completed(f.job(), f.now()), 0)
        f.call('PetStationed', { pet_guid: next, build_guid: 1, build_type: 1 })
        f.advance(1)
        assert.equal(completed(f.job(), f.now()), 1)
        const work = f.state().home.productionWork
        assert.equal(workCompare(work.pets[f.workerGuid].balance, { n: '119', d: '2' }), 0)
        assert.equal(workCompare(work.pets[next].balance, { n: '119', d: '2' }), 0)
        assert.equal(workCompare(work.stats.spent, 1), 0)
        f.call('ProductCancel', { guid: 1, is_all: true })
        assert.equal(f.bag(350000), 1)
        assert.equal(f.bag(300000), 997)
        assert.equal(workCompare(f.state().home.productionWork.stats.spent, 1), 0)
        assert.equal(f.state().home.productionJobs[1].length, 0)
    } finally {
        f.close()
    }
})

test('two real production buildings share the final dish in stable building order without retroactive recovery', () => {
    const f = productionWorkGameFixture('work-game-shared-food')
    try {
        const secondBuild = 992952,
            buildId = 20231,
            next = otherWorker(f, buildId, 2)
        f.edit((state) =>
            state.home.builds.push({
                guid: secondBuild,
                build_id: buildId,
                build_type: 2,
                status: 1,
                locate: { block_id: 101, anchor: 6750238, direction: 0 },
            }),
        )
        f.call('PetStationed', { pet_guid: next, build_guid: secondBuild, build_type: 1 })
        f.start(5)
        f.call('ProductStart', { build_guid: secondBuild, product_id: 302001, count: 5 })
        const seconds = Math.max(f.job().seconds, f.state().home.productionJobs[secondBuild][0].seconds)
        f.advance(2 * seconds)
        assert.equal(f.pet().work_pause, true)
        assert.equal(f.state().pets.find((pet) => pet.guid === next).work_pause, true)
        f.advance(100)
        f.addFood()
        assert.equal(f.pet().work_pause, false)
        assert.equal(f.state().pets.find((pet) => pet.guid === next).work_pause, true)
        assert.equal(f.canteen().foods.length, 0)
        f.advance(3 * f.job().seconds)
        assert.equal(completed(f.job(), f.now()), 5)
        assert.equal(completed(f.state().home.productionJobs[secondBuild][0], f.now()), 2)
        assert.equal(f.bag(9002901), 99)
    } finally {
        f.close()
    }
})

test('SQLite reopen preserves fractional work and offline settlement matches observed ticks through fatigue and feeding', () => {
    const parent = path.resolve(os.tmpdir()),
        dir = fs.mkdtempSync(path.join(parent, 'production-work-b295-'))
    assert.equal(path.dirname(path.resolve(dir)), parent)
    let frequent, offline, fractional
    try {
        frequent = productionWorkGameFixture('work-game-frequent', {
            file: path.join(dir, 'frequent.sqlite'),
            satiety: 12,
            laborGrade: 20,
        })
        offline = productionWorkGameFixture('work-game-offline', {
            file: path.join(dir, 'offline.sqlite'),
            satiety: 12,
            laborGrade: 20,
        })
        for (const f of [frequent, offline]) {
            f.addFood()
            f.start(10)
            f.start(10)
        }
        for (let second = 0; second < 100; second++) frequent.advance(1)
        offline.advance(100, false)
        offline.restart()
        assert.equal(frequent.pet().satiety_val, 17)
        assert.equal(offline.pet().satiety_val, 17)
        assert.deepEqual(offline.state().home.productionWork.stats, frequent.state().home.productionWork.stats)
        assert.deepEqual(
            offline.state().home.productionJobs[1].map((job) => [completed(job, offline.now()), job.workProjection]),
            frequent.state().home.productionJobs[1].map((job) => [completed(job, frequent.now()), job.workProjection]),
        )
        assert.equal(offline.bag(9002901), 99)
        fractional = productionWorkGameFixture('work-game-fractional-reopen', {
            file: path.join(dir, 'fractional.sqlite'),
            satiety: 2,
        })
        fractional.start(2)
        fractional.advance(1)
        const balance = structuredClone(fractional.state().home.productionWork.pets[fractional.workerGuid].balance)
        assert.equal(workCompare(balance, { n: '3', d: '2' }), 0)
        fractional.restart()
        assert.deepEqual(fractional.state().home.productionWork.pets[fractional.workerGuid].balance, balance)
        fractional.advance(1)
        assert.equal(fractional.pet().satiety_val, 1)
        assert.equal(completed(fractional.job(), fractional.now()), 1)
    } finally {
        frequent?.close()
        offline?.close()
        fractional?.close()
        assert.equal(path.dirname(path.resolve(dir)), parent)
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('login projects a leftover production satiety ledger before farm labor reads it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azur-satiety-login-'))
    const f = productionWorkGameFixture('satiety-login-ledger', {
        file: path.join(dir, 'save.sqlite'),
        layoutVersion: 5,
        satiety: 20,
        homeAutomationPolicy: configuration().homeAutomationPolicy,
    })
    try {
        f.start(2)
        f.call('PetStationed', { pet_guid: '0', build_guid: 1, build_type: 1, out_hub: true })
        assert.equal(String(f.state().home.builds.find((build) => build.guid === 1).station_pet_guid ?? '0'), '0')
        f.edit((state) => {
            const pet = state.pets.find((row) => row.guid === f.workerGuid)
            const record = state.home.productionWork.pets[f.workerGuid]
            assert(record, 'Production leave still keeps the private satiety ledger')
            state.home.builds.push({
                guid: 20,
                build_id: 20171,
                build_type: 2,
                status: 1,
                locate: { block_id: 101, anchor: 0, direction: 0 },
                auto_info: { water_pet: f.workerGuid },
            })
            Object.assign(pet, {
                work_status: 5,
                work_build: 20,
                capacity_id: 1002,
                satiety_val: record.lastWire - 1,
            })
        })
        f.restart()
        const record = f.state().home.productionWork.pets[f.workerGuid]
        assert.equal(f.pet().satiety_val, record.lastWire)
    } finally {
        f.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
