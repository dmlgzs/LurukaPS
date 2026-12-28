import test from 'node:test'
import assert from 'node:assert/strict'
import { ranchFixture } from './ranch-fixture.js'
import { ranchPetDrops, ranchSeconds, ranchWorkerLimit } from '../src/ranch.js'
import { ErrorCode } from '../src/error-codes.js'
import { createPets } from '../src/pets.js'

const currentDrops = (f) =>
    String(f.tables.find('pet_home_talent', 500001).farmProducts)
        .split('|')
        .map((id) => f.tables.find('home_drop', Number(id)))
const firstPeriod = (f) => Math.min(...currentDrops(f).map((row) => row.dropTime))

test('6162 times each producer with its ranch harvester and preserves partial progress on withdrawal', () => {
    const f = ranchFixture('ranch-care-collector', { automation: true, layoutVersion: 5 })
    try {
        const worker = f.store.transact(f.session.id, 0, (s) => {
            const pet = createPets(f.tables, s, 500023, 1)[0]
            pet.satiety_val = 60
            pet.talent_id = []
            pet.labor_infos.find((r) => r.labor_id === 9).labor_grade = 30
            return pet.guid
        })
        const ranch = () => f.state().home.ranches[201]
        const clock = (index) => ranch().product_pets[index].drop_times[0]
        f.assign()
        assert.equal(clock(0).seconds, 720)
        f.elapse(180)
        const frames = f.assign(worker, 0, 2)
        const sync = frames.find((p) => p.id === 6102)
        assert(sync && frames.indexOf(sync) < frames.findIndex((p) => p.id === 6162))
        const wire = f.protocol
            .decode('SCHomeSync', sync.payload)
            .home_builds.find(
                (build) => build.build_type === 53 && build.ranch_pet_work_info.block_id === 201,
            ).ranch_pet_work_info
        assert.equal(wire.harvest_pet, worker)
        assert.equal(clock(0).seconds, 648)
        assert.equal(clock(0).time, f.now() + 486)
        assert.equal(Number(wire.product_pets[0].drop_times[0].time), clock(0).time)
        f.assign(f.pets[1], 2)
        assert.equal(clock(1).seconds, 648)
        assert.equal(clock(1).time, f.now() + 648)
        f.assign('0', 0, 2)
        assert.equal(clock(0).time, f.now() + 540)
        assert.equal(clock(1).time, f.now() + 720)
        f.assign(worker, 3)
        for (const row of ranch().product_pets[2].drop_times)
            assert.equal(row.seconds, f.tables.find('home_drop', row.drop_id).dropTime)
        assert.deepEqual(ranch().drops, [])
    } finally {
        f.close()
    }
})

test('6162 distinguishes missing home data from a missing harvest ability without disturbing an occupied slot', () => {
    const f = ranchFixture('ranch-profile-eligibility', { layoutVersion: 5 })
    try {
        let wolf
        f.store.transact(f.session.id, 0, (s) => {
            wolf = createPets(f.tables, s, 500062, 1)[0].guid
        })
        assert(!f.tables.find('pet_home_talent', 500062))
        f.assign()
        const before = structuredClone(f.state())
        assert.throws(() => f.assign(wolf), { code: ErrorCode.PetHomeConfNotExist })
        assert.throws(() => f.assign(f.pets[1], 0, 2), { code: ErrorCode.PetLaborNotMatch })
        assert.deepEqual(f.state(), before)
    } finally {
        f.close()
    }
})
test('6162 assigns current role/slot and removes battle and mount bindings before home/pet sync', () => {
    const f = ranchFixture('ranch-assign')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.player.heros_info.heros[0].pet_id = f.pets[0]
            s.pets.find((p) => p.guid === f.pets[0]).hero_id = s.player.heros_info.heros[0].guid
            s.world.mount = f.pets[0]
            s.world.status = 1
            s.world.mount_status = 1
        })
        const out = f.assign(),
            s = f.state(),
            worker = s.pets.find((p) => p.guid === f.pets[0])
        assert(out.some((packet) => packet.id === 6162))
        assert(out.some((p) => p.id === 6102))
        assert(out.some((p) => p.id === 6517))
        assert.equal(worker.work_status, 6)
        assert.equal(worker.work_build, 201)
        assert.equal(worker.capacity_id, 6002)
        assert.equal(worker.hero_id, '0')
        assert.equal(s.player.heros_info.heros[0].pet_id, '0')
        assert.equal(s.world.mount, '0')
        const wire = f.protocol
            .decode('SCHomeSync', out.find((p) => p.id === 6102).payload)
            .home_builds.find((b) => b.build_type === 53)
        assert.equal(wire.ranch_pet_work_info.block_id, 201)
        assert.equal(wire.ranch_pet_work_info.product_pets[0].slot, 1)
        assert(
            wire.ranch_pet_work_info.product_pets[0].drop_times.every(
                (c) => c.time === f.now() + f.tables.find('home_drop', c.drop_id).dropTime,
            ),
        )
        f.assign()
        assert(!f.state().home.ranches[201].product_pets.some((row) => row.pet_guid === f.pets[0]))
        assert.equal(f.state().pets.find((pet) => pet.guid === f.pets[0]).work_status, 0)
    } finally {
        f.close()
    }
})

test('all current pet farmProducts rows use their real drops and the native capacity exceeds old petLimit=2', () => {
    const f = ranchFixture('ranch-capacity', { pets: 13 })
    try {
        const seen = new Set()
        for (const row of f.tables.get('pet_home_talent'))
            for (const drop of ranchPetDrops(f.tables, { config_id: row.id })) seen.add(drop.id)
        assert.equal(seen.size, 58)
        assert.equal(ranchWorkerLimit(f.tables, f.state()), 12)
        for (let i = 0; i < 12; i++) f.assign(f.pets[i], i + 1)
        assert.equal(f.state().home.ranches[201].product_pets.length, 12)
        const before = f.store.load(f.session.id)
        assert.throws(
            () => f.assign(f.pets[12], 13),
            (e) => e.code === ErrorCode.HomeRanchLvPosLimit,
        )
        assert.deepEqual(f.store.load(f.session.id), before)
    } finally {
        f.close()
    }
})

test('ranch production is due only on its actual period, creates configured loot and caps visible drops', () => {
    const f = ranchFixture('ranch-production')
    try {
        f.assign()
        const sql = () => f.store.db.prepare('select total_changes() as n').get().n
        const before = sql()
        f.elapse(firstPeriod(f) - 1)
        assert.deepEqual(f.tick(), [])
        assert.equal(sql(), before)
        f.elapse(1)
        const packets = f.tick()
        assert(packets.some((p) => p.id === 6102))
        const ranch = f.state().home.ranches[201],
            expected = currentDrops(f).filter((row) => row.dropTime === firstPeriod(f))
        assert.equal(ranch.drops.length, expected.length)
        for (const drop of ranch.drops) {
            const row = expected.find((r) => r.id === drop.drop_id)
            assert.equal(drop.pet_guid, f.pets[0])
            assert.equal(drop.item.itemid, Number(row.itemId))
            assert.equal(drop.item.itemnum, row.minValue)
        }
        assert.equal(
            f.state().player.sbag_infos.items.filter((i) => expected.some((r) => Number(r.itemId) === i.itemid)).length,
            0,
        )
        let calls = 0
        f.setRoll(() => {
            calls++
            return 0
        })
        f.elapse(1000000000)
        f.tick()
        const full = f.state().home.ranches[201]
        assert.equal(full.drops.length, f.tables.get('home_ranch')[0].petProductLimit)
        assert.equal(new Set(full.drops.map((d) => d.guid)).size, full.drops.length)
        assert(calls <= 40, 'catch-up work is bounded by capacity, not elapsed intervals')
        calls = 0
        f.elapse(firstPeriod(f))
        f.tick()
        assert.equal(calls, 0)
    } finally {
        f.close()
    }
})

test('production waits for the real current period; labor and technology adjust that configured period', () => {
    const f = ranchFixture('ranch-probability')
    try {
        f.setRoll((max) => max - 1)
        f.assign()
        f.elapse(firstPeriod(f) - 1)
        f.tick()
        assert.deepEqual(f.state().home.ranches[201].drops, [])
        f.elapse(1)
        f.tick()
        assert(f.state().home.ranches[201].drops.length > 0)
        const s = f.state(),
            pet = s.pets.find((p) => p.guid === f.pets[0]),
            row = ranchPetDrops(f.tables, pet)[0]
        pet.labor_infos = [{ labor_id: 9, labor_grade: 20 }]
        const reduction = f.tables.find('home_labor_efficiency', 20).PastureTimeReduct
        assert.equal(ranchSeconds(f.tables, s, pet, row), Math.floor(row.dropTime * (1 - reduction / 10000)))
        s.home.technology.levels[20087] = { level: 1 }
        assert.equal(
            ranchSeconds(f.tables, s, pet, row),
            Math.floor(row.dropTime * (1 - 909 / 10000) * (1 - reduction / 10000)),
        )
        pet.satiety_val = 0
        const fatigue = Number(f.tables.get('game').find((r) => r.title === 'HOME_LABOR_PASTURE_DECREASE').value)
        assert.equal(
            ranchSeconds(f.tables, s, pet, row),
            Math.floor(row.dropTime * (1 - 909 / 10000) * (1 - ((reduction / 10000) * fatigue) / 10000)),
        )
    } finally {
        f.close()
    }
})

test('current guaranteed base streams succeed at both ends of the valid RNG range', () => {
    const f = ranchFixture('ranch-rate-boundary')
    try {
        f.assign()
        const row = currentDrops(f)[0]
        assert.equal(row.rate, 10000)
        f.setRoll(() => 0xffffffff)
        f.elapse(row.dropTime)
        f.tick()
        const drops = f.state().home.ranches[201].drops.filter((drop) => drop.drop_id === row.id)
        assert.equal(drops.length, 1)
        f.setRoll(() => 0)
        f.elapse(row.dropTime)
        f.tick()
        assert.equal(f.state().home.ranches[201].drops.filter((drop) => drop.drop_id === row.id).length, 2)
    } finally {
        f.close()
    }
})

test('changing the current technology period retains fractional progress rather than restarting production', () => {
    const f = ranchFixture('ranch-retiming')
    try {
        f.assign()
        const basePeriod = currentDrops(f)[0].dropTime
        const elapsed = Math.floor(basePeriod / 4)
        f.elapse(elapsed)
        f.store.transact(f.session.id, 0, (s) => {
            s.home.technology.levels[20087] = { level: 1 }
        })
        f.call('HomeTechnologyTypeInfo', { type: 2 })
        const clock = f.state().home.ranches[201].product_pets[0].drop_times[0]
        const seconds = Math.floor(basePeriod * (1 - 909 / 10000))
        assert.equal(clock.seconds, seconds)
        assert.equal(clock.time, f.now() + Math.ceil(((basePeriod - elapsed) / basePeriod) * seconds))
        f.elapse(clock.time - f.now() - 1)
        assert.deepEqual(f.tick(), [])
        f.elapse(1)
        f.tick()
        assert(f.state().home.ranches[201].drops.length > 0)
    } finally {
        f.close()
    }
})

test('moving roles and returning from the home hub removes old clocks and preserves unrelated workers', () => {
    const f = ranchFixture('ranch-release')
    try {
        f.assign()
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === f.pets[0]).labor_infos = [{ labor_id: 9, labor_grade: 1 }]
        })
        f.assign(f.pets[0], 0, 2)
        assert.deepEqual(f.state().home.ranches[201].product_pets, [])
        assert.equal(f.state().home.ranches[201].harvest_pet, f.pets[0])
        f.assign(f.pets[1], 1)
        f.call('PetStationInHomeHub', { pet_guid: f.pets[0], type: 1 })
        assert.equal(f.state().home.ranches[201].harvest_pet, '0')
        assert.equal(f.state().home.ranches[201].product_pets[0].pet_guid, f.pets[1])
        assert.equal(f.state().pets.find((p) => p.guid === f.pets[0]).work_status, 0)
        assert(!f.state().home.stationPets.includes(f.pets[0]))
        f.call('RanchSetPetOption', { block_id: 201, slot: 1, pet_guid: '0', work_type: 1, out_hub: true })
        f.elapse(1000)
        assert.deepEqual(f.tick(), [])
    } finally {
        f.close()
    }
})

test('locked ranch, foreign pets, bad roles and encoding failure leave worker and clock state unchanged', () => {
    const f = ranchFixture('ranch-invalid', { level: 1 })
    try {
        let before = f.store.load(f.session.id)
        assert.throws(
            () => f.assign(),
            (e) => e.code === ErrorCode.HomeRanchSysLock,
        )
        assert.deepEqual(f.store.load(f.session.id), before)
        f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 15
        })
        for (const req of [
            { block_id: 999, slot: 1, pet_guid: f.pets[0], work_type: 1 },
            { block_id: 201, slot: 1, pet_guid: '144115188075855871', work_type: 1 },
            { block_id: 201, slot: 1, pet_guid: f.pets[0], work_type: 3 },
        ]) {
            before = f.store.load(f.session.id)
            assert.throws(() => f.call('RanchSetPetOption', req))
            assert.deepEqual(f.store.load(f.session.id), before)
        }
        const packet = f.game.packet
        before = f.store.load(f.session.id)
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoHomeSync') throw Error('ranch encoding failed')
            return packet.call(this, name, ...args)
        }
        assert.throws(() => f.assign(), /ranch encoding failed/)
        assert.deepEqual(f.store.load(f.session.id), before)
        f.game.packet = packet
        f.assign()
        f.elapse(firstPeriod(f))
        before = f.store.load(f.session.id)
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoHomeSync') throw Error('ranch tick failed')
            return packet.call(this, name, ...args)
        }
        assert.throws(() => f.tick(), /ranch tick failed/)
        assert.deepEqual(f.store.load(f.session.id), before)
        f.game.packet = packet
        f.tick()
        assert(f.state().home.ranches[201].drops.length > 0)
        const saved = f.state().home.ranches[201]
        const login = f.call('EnterGame', { open_id: 'ranch-invalid' }, {})
        assert.equal(
            f.protocol
                .decode('SCHomeSync', login.find((p) => p.id === 6102).payload)
                .home_builds.find((p) => p.build_type === 53).ranch_pet_work_info.drops.length,
            saved.drops.length,
        )
        assert.deepEqual(f.state().home.ranches[201], saved)
    } finally {
        f.close()
    }
})
