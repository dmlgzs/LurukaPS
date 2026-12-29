import test from 'node:test'
import assert from 'node:assert/strict'
import { ranchFixture } from './ranch-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { currentPetSatietyBalance } from '../src/production-work.js'
import { workFraction } from '../src/production-work-fractions.js'

function remote(f) {
    f.store.transact(f.session.id, 0, (state) => {
        state.world.map_id = 101
        state.combat = undefined
    })
}
function unchangedFailure(f, run, verify) {
    const before = structuredClone(f.state())
    assert.throws(run, verify)
    assert.deepEqual(f.state(), before)
}

test('an invalid ranch harvest role cannot block login or consume the floor before a valid reassignment', (t) => {
    const name = 'ranch-stale-harvester'
    const f = ranchFixture(name, { automation: true, layoutVersion: 5 })
    t.after(() => f.close())
    remote(f)
    const guid = f.pets[1]
    const edit = (fn) => f.store.transact(f.session.id, 0, (s) => fn(s.pets.find((p) => p.guid === guid)))
    const ranch = () => f.state().home.ranches[201]
    const worker = () => f.state().pets.find((p) => p.guid === guid)
    const constant = (title) => Number(f.tables.get('game').find((x) => x.title === title).value)
    const labor_id = constant('HOME_PET_RANCH_HARVEST_LABORTYPE')
    edit((p) => Object.assign(p, { labor_infos: [{ labor_id, labor_grade: 1 }], satiety_val: 100 }))
    f.assign()
    const unassisted = f.productionPeriod()
    f.assign(guid, 0, 2)
    assert(f.productionPeriod() < unassisted)
    edit((p) => {
        p.capacity_id = constant('HOME_PET_RANCH_PRODUCE_ATTRIBUTE')
    })
    f.elapse(unassisted)
    const login = () => f.call('EnterGame', { open_id: name }, {})
    assert(login().some((p) => p.id === 6102))
    const floor = structuredClone(ranch().drops)
    assert(floor.length > 0)
    assert.equal(f.productionPeriod(), unassisted)
    assert.equal(worker().satiety_val, 100)
    assert.equal(ranch().stores.length, 0)
    assert.equal(f.state().home.automation.labor[guid], undefined)
    edit((p) => {
        p.capacity_id = constant('HOME_PET_RANCH_HARVEST_ATTRIBUTE')
        p.labor_infos = [{ labor_id, labor_grade: 0 }]
    })
    login()
    assert.deepEqual(ranch().drops, floor)
    assert.equal(ranch().stores.length, 0)
    f.assign('0', 0, 2)
    edit((p) => {
        p.labor_infos = [{ labor_id, labor_grade: 1 }]
    })
    f.assign(guid, 0, 2)
    login()
    assert.equal(ranch().drops.length, 0)
    const stored = structuredClone(ranch().stores)
    assert(stored.length > 0)
    login()
    assert.deepEqual(ranch().stores, stored)
})
test('remote 6163 collects every assisted cycle beyond one floorful and does not replay the same production', () => {
    const f = ranchFixture('ranch-remote-capacity', { automation: true, layoutVersion: 5, pets: 11 })
    try {
        remote(f)
        const worker = f.pets[10]
        f.store.transact(f.session.id, 0, (s) => {
            const pet = s.pets.find((p) => p.guid === worker)
            Object.assign(pet, { labor_infos: [{ labor_id: 9, labor_grade: 1 }], satiety_val: 100 })
        })
        for (let i = 0; i < 10; i++) f.assign(f.pets[i], i + 1)
        const period = f.productionPeriod()
        assert.equal(period, 720)
        f.assign(worker, 0, 2)
        assert.equal(f.productionPeriod(), 712)
        // 10 workers × two guaranteed products × 60 cycles, while the
        // harvester still has 25 satiety. These items only take two storage slots.
        f.elapse(period * 60)
        const frames = f.call('RanchGetStoreReward', { u32: 201 })
        const items = f.protocol.decode('Rewards', frames.find((p) => p.id === 6163).payload).rewards
        assert.equal(
            items.reduce((n, r) => n + r.itemnum, 0),
            1200,
        )
        assert.deepEqual(items.map((r) => [r.itemid, r.itemnum]).sort(), [
            [302012, 600],
            [302019, 600],
        ])
        const ranch = f.state().home.ranches[201]
        assert.equal(ranch.drops.length, 0)
        assert.equal(ranch.stores.length, 0)
        assert.equal(ranch.nextDropGuid, 1201)
        assert.equal(f.state().pets.find((p) => p.guid === worker).satiety_val, 25)
        assert.throws(
            () => f.call('RanchGetStoreReward', { u32: 201 }),
            (e) => e.code === ErrorCode.HomeRanchStoreIsNull,
        )
    } finally {
        f.close()
    }
})
test('remote ranch stores a due drop before the next satiety event and settles 6163 before a timer can run', () => {
    const f = ranchFixture('ranch-remote-due', { automation: true, layoutVersion: 5 })
    const ranch = () => f.state().home.ranches[201]
    const tick = () => f.game.tick(f.session.id, f.session)
    const claim = () => f.call('RanchGetStoreReward', { u32: 201 })
    const goods = (frames) =>
        f.protocol
            .decode('Rewards', frames.find((p) => p.id === 6163).payload)
            .rewards.map(({ itemid, itemnum }) => [itemid, itemnum])
            .sort()
    try {
        remote(f)
        f.store.transact(f.session.id, 0, (s) => {
            const pet = s.pets.find((p) => p.guid === f.pets[1])
            pet.labor_infos = [{ labor_id: 9, labor_grade: 1 }]
            pet.satiety_val = 100
        })
        f.assign()
        assert.equal(f.productionPeriod(), 720)
        f.assign(f.pets[1], 0, 2)
        const period = f.productionPeriod()
        assert.equal(period, 712)
        const advanceToDue = () => {
            const due = f.now() + period
            while (f.state().home.automation.nextAt && f.state().home.automation.nextAt < due) {
                const dt = f.state().home.automation.nextAt - f.now()
                assert(dt > 0)
                f.elapse(dt)
                tick()
            }
            assert(f.state().home.automation.nextAt > due)
            f.elapse(due - f.now())
        }
        const expected = [
            [302012, 1],
            [302019, 1],
        ]
        advanceToDue()
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === this.byId.get(6102).rsp) throw Error('ranch-store-sync')
                return encode.call(this, type, ...args)
            }
            assert.throws(tick, /ranch-store-sync/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const frames = tick()
        const sync = f.protocol.decode('SCHomeSync', frames.find((p) => p.id === 6102).payload)
        const presented = sync.home_builds.find(
            (b) => b.build_type === 53 && b.ranch_pet_work_info.block_id === 201,
        ).ranch_pet_work_info
        assert.deepEqual(presented.stores.map((r) => [r.itemid, r.itemnum]).sort(), expected)
        assert.deepEqual(presented.drops, [])
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(goods(claim()), expected)
        assert.equal(ranch().stores.length, 0)
        advanceToDue()
        assert.deepEqual(goods(claim()), expected)
        tick()
        assert.equal(ranch().stores.length, 0)
        assert.equal(ranch().drops.length, 0)
        assert.throws(claim, { code: ErrorCode.HomeRanchStoreIsNull })
    } finally {
        f.close()
    }
})

test('6162 settles fractional labor before withdrawal and 6011 formation transfer without billing the idle gap', () => {
    const f = ranchFixture('ranch-fraction-boundaries', { automation: true, layoutVersion: 5 })
    const pet = () => f.state().pets.find((row) => row.guid === f.pets[1])
    const balance = () => currentPetSatietyBalance(f.state(), pet())
    const remove = () =>
        f.call('RanchSetPetOption', { block_id: 201, slot: 0, work_type: 2, pet_guid: '0', out_hub: true })
    try {
        remote(f)
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(
                s.pets.find((p) => p.guid === f.pets[1]),
                { labor_infos: [{ labor_id: 9, labor_grade: 1 }], satiety_val: 100 },
            )
        })
        f.assign(f.pets[1], 0, 2)
        f.elapse(1)
        f.game.tick(f.session.id, f.session)
        f.elapse(299)
        const encode = f.protocol.encode
        const before = structuredClone(f.state())
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === this.byId.get(6102).rsp) throw Error('withdraw-codec')
                return encode.call(this, name, ...args)
            }
            assert.throws(remove, /withdraw-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        remove()
        assert.deepEqual(balance(), workFraction(100 * 576 - 300, 576))
        f.elapse(100)
        f.assign(f.pets[1], 0, 2)
        f.elapse(277)
        const hero = f.state().player.heros_info.heros[0]
        f.call('WearPet', { hero_guid: hero.guid, pet_guid: f.pets[1] })
        assert.equal(f.state().home.ranches[201].harvest_pet, '0')
        assert.equal(pet().hero_id, hero.guid)
        assert.equal(pet().satiety_val, 98)
        assert.deepEqual(balance(), workFraction(100 * 576 - 577, 576))
    } finally {
        f.close()
    }
})

test('6517 distinguishes the ranch producer slot from the 6552 harvester withdrawal after relogin', () => {
    const name = 'ranch-role-time'
    const f = ranchFixture(name, { automation: true, layoutVersion: 5 })
    const [producer, harvester] = f.pets
    const profile = (packets, guid) =>
        packets
            .filter((p) => p.id === 6517)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(6517).rsp, p.payload).pet_infos?.pets ?? [])
            .findLast((row) => row.guid === guid)
    try {
        remote(f)
        f.store.transact(f.session.id, 0, (state) => {
            const pet = state.pets.find((p) => p.guid === harvester)
            pet.labor_infos = [{ labor_id: 9, labor_grade: 1 }]
            pet.satiety_val = 100
        })
        assert.equal(profile(f.assign(), producer).work_start_time, 0)
        const unassisted = structuredClone(f.state().home.ranches[201].product_pets)
        assert.equal(f.productionPeriod(), 720)
        assert.equal(profile(f.assign(harvester, 0, 2), harvester).work_start_time, f.now())
        const clock = structuredClone(f.state().home.ranches[201].product_pets[0])
        f.store.transact(f.session.id, 0, (s) => {
            // Old assignments could retain the last crafting time and omit
            // the harvester time and the redundant hub membership.
            s.pets.find((p) => p.guid === producer).work_start_time = f.now() - 300
            delete s.pets.find((p) => p.guid === harvester).work_start_time
            s.home.stationPets = s.home.stationPets.filter((id) => id !== harvester)
        })
        const session = {}
        const login = f.call('EnterGame', { open_id: name, reconnect: true }, session)
        const ranch = () => f.state().home.ranches[201]
        const assigned = profile(login, harvester)
        assert.equal(assigned.work_status, 6)
        assert(assigned.work_start_time > 0)
        assert.equal(profile(login, producer).work_start_time, 0)
        assert.deepEqual(ranch().product_pets, [clock])
        assert.equal(ranch().harvest_pet, harvester)
        const withdraw = () => f.call('PetStationInHomeHub', { type: 1, pet_guid: harvester }, session)
        const before = structuredClone(f.state())
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (kind, ...args) {
                if (kind === this.byId.get(6517).rsp) throw Error('withdraw-profile')
                return encode.call(this, kind, ...args)
            }
            assert.throws(withdraw, /withdraw-profile/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const result = withdraw()
        assert(result.some((p) => p.id === 6552))
        assert.equal(profile(result, harvester).work_start_time, 0)
        assert.equal(profile(result, harvester).work_status, 0)
        assert.equal(ranch().harvest_pet, '0')
        assert.deepEqual(ranch().product_pets, unassisted)
    } finally {
        f.close()
    }
})

test('6162 remotely assigns, keeps existing products and clocks, switches roles and removes from map101', () => {
    const f = ranchFixture('ranch-remote-lifecycle')
    try {
        remote(f)
        const frame = f.request('RanchSetPetOption', { block_id: 201, slot: 1, pet_guid: f.pets[0], work_type: 1 }),
            first = f.game.dispatch(f.session, frame)
        assert(first.some((packet) => packet.id === 6162))
        assert(first.some((packet) => packet.id === 6102))
        assert(first.some((packet) => packet.id === 6517))
        const clock = structuredClone(f.state().home.ranches[201].product_pets[0].drop_times)
        const period = f.productionPeriod()
        f.elapse(Math.floor(period / 2))
        f.game.dispatch(f.session, frame) // Exact RPC retry, not a new same-GUID UI click (which removes the worker).
        assert.deepEqual(f.state().home.ranches[201].product_pets[0].drop_times, clock)
        f.elapse(period - Math.floor(period / 2))
        f.tick()
        const produced = structuredClone(f.state().home.ranches[201].drops)
        assert(produced.length > 0)
        f.store.transact(f.session.id, 0, (state) => {
            state.pets.find((pet) => pet.guid === f.pets[0]).labor_infos = [{ labor_id: 9, labor_grade: 1 }]
        })
        f.assign(f.pets[0], 0, 2)
        let ranch = f.state().home.ranches[201]
        assert.equal(ranch.harvest_pet, f.pets[0])
        assert.equal(ranch.product_pets.length, 0)
        assert.deepEqual(ranch.drops, produced)
        f.assign(f.pets[0], 2, 1)
        ranch = f.state().home.ranches[201]
        assert.equal(ranch.harvest_pet, '0')
        assert.equal(ranch.product_pets[0].slot, 2)
        assert(ranch.product_pets[0].drop_times.every((entry) => entry.time > f.now()))
        assert.deepEqual(ranch.drops, produced)
        f.call('RanchSetPetOption', { block_id: 201, slot: 2, work_type: 1, pet_guid: '0', out_hub: true })
        assert.equal(f.state().home.ranches[201].product_pets.length, 0)
        assert.deepEqual(f.state().home.ranches[201].drops, produced)
        assert.equal(f.state().pets.find((pet) => pet.guid === f.pets[0]).work_status, 0)
        assert.equal(f.state().world.map_id, 101)
    } finally {
        f.close()
    }
})

test('6162 keeps battle, block unlock, ownership and slot rules while physical pickup remains home-only', () => {
    const f = ranchFixture('ranch-remote-guards')
    try {
        remote(f)
        unchangedFailure(
            f,
            () => f.assign(f.pets[0], 0, 1),
            (error) => error.code === ErrorCode.HomeRanchLvPosLimit,
        )
        unchangedFailure(
            f,
            () => f.assign('999999999'),
            (error) => error.code === ErrorCode.PetNotExist,
        )
        unchangedFailure(
            f,
            () => f.call('RanchSetPetOption', { block_id: 999, work_type: 1, slot: 1, pet_guid: f.pets[0] }),
            (error) => error.code === ErrorCode.HomeRanchNotExist,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 1
        })
        unchangedFailure(
            f,
            () => f.assign(),
            (error) => error.code === ErrorCode.HomeRanchSysLock,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 15
            const id = String(state.player.basic_info.id)
            state.combat = {
                map_id: 101,
                hatred: { players: { [id]: { id, target_obj_ids: ['999999999'], player_obj_ids: [] } }, objects: {} },
            }
        })
        unchangedFailure(
            f,
            () => f.assign(),
            (error) => error.code === ErrorCode.PlayerInFight,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.combat = undefined
        })
        // PageHomeRanch claims storage from any scene; picking drops up does not.
        unchangedFailure(
            f,
            () => f.call('RanchGetStoreReward', { u32: 201 }),
            (error) => error.code === ErrorCode.HomeRanchStoreIsNull,
        )
        for (const [name, request] of [
            ['RanchPetAutoGetReward', { block_id: 201, reward_guid: 1 }],
            ['RanchPlayerGetReward', { block_id: 201, reward_guids: [1] }],
        ])
            unchangedFailure(
                f,
                () => f.call(name, request),
                (error) => error.code === ErrorCode.PlayerNotInHome,
            )
    } finally {
        f.close()
    }
})

test('remote6162 ACK, HomeSync and SQL failure roll back pending references and saved state before a single successful retry', () => {
    const f = ranchFixture('ranch-remote-atomic')
    try {
        remote(f)
        f.store.transact(
            f.session.id,
            0,
            (state) => {
                state.ranchRemoteMarker = 'unflushed'
            },
            { defer: true },
        )
        const pending = f.store.pending.get(f.session.id),
            before = structuredClone(f.state()),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            saved = sql(),
            original = f.protocol.encode.bind(f.protocol)
        for (const type of ['ProtoNullRsp', 'SCHomeSync']) {
            f.protocol.encode = (name, value) => {
                if (name.split('.').at(-1) === type) throw Error(`injected ${type}`)
                return original(name, value)
            }
            assert.throws(() => f.assign(), new RegExp(`injected ${type}`))
            assert.equal(f.store.pending.get(f.session.id), pending)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), saved)
        }
        f.protocol.encode = original
        f.store.db.exec(
            "CREATE TRIGGER reject_ranch_remote BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'injected ranch SQL'); END",
        )
        assert.throws(() => f.assign(), /injected ranch SQL/)
        assert.equal(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        f.store.db.exec('DROP TRIGGER reject_ranch_remote')
        const frame = f.request('RanchSetPetOption', { block_id: 201, slot: 1, pet_guid: f.pets[0], work_type: 1 })
        f.game.dispatch(f.session, frame)
        assert.equal(f.state().home.ranches[201].product_pets.length, 1)
        assert.equal(f.state().ranchRemoteMarker, 'unflushed')
        assert.equal(f.store.pending.has(f.session.id), false)
        const clock = structuredClone(f.state().home.ranches[201].product_pets[0].drop_times)
        f.game.dispatch(f.session, frame)
        assert.deepEqual(f.state().home.ranches[201].product_pets[0].drop_times, clock)
    } finally {
        f.close()
    }
})

test('6162 enforces both current system171 clauses and rejects damaged or unsupported future gates without mutation', () => {
    const f = ranchFixture('ranch-remote-system171', { prepareSystems: false })
    try {
        remote(f)
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 14
        })
        unchangedFailure(
            f,
            () => f.assign(),
            (error) => error.code === ErrorCode.SystemLock,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 15
            state.taskRecords = state.taskRecords.filter((row) => row.task_id !== 106010)
            state.tasks = state.tasks.filter((row) => row.task_id !== 106010)
        })
        unchangedFailure(
            f,
            () => f.assign(),
            (error) => error.code === ErrorCode.SystemLock,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 14
        })
        unchangedFailure(
            f,
            () => f.assign(),
            (error) => error.code === ErrorCode.SystemLock,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 15
            state.tasks.push({ task_id: 106010, finish_nodes: [195], nodes: [] })
            // Publish the controlled unlock just as a real story/level response
            // would; earlier rejection checkpoints deliberately kept it locked.
            f.game.systemUnlocks.prepare(state)
        })
        const find = f.tables.find.bind(f.tables),
            original = find('system_unlock', 171)
        try {
            for (const [row, code] of [
                [undefined, ErrorCode.GameConfig],
                [{ ...original, unlockCondi: null }, ErrorCode.GameConfig],
                [{ ...original, unlockCondi: '(12045#106010#195)&&(2004#bad)' }, ErrorCode.GameConfig],
                [{ ...original, unlockCondi: '(12045#106010#195)||(2004#15)' }, ErrorCode.FunctionClosed],
                [{ ...original, unlockCondi: '(999999#1)' }, ErrorCode.FunctionClosed],
            ]) {
                f.tables.find = (name, id) => (name === 'system_unlock' && id === 171 ? row : find(name, id))
                unchangedFailure(
                    f,
                    () => f.assign(),
                    (error) => error.code === code,
                )
            }
        } finally {
            f.tables.find = find
        }
        f.assign()
        assert.equal(f.state().home.ranches[201].product_pets.length, 1)
    } finally {
        f.close()
    }
})
