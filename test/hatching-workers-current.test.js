import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-hatching-workers-current-'))
process.env.LURUKAPS_DIAGNOSTICS_FILE = path.join(artifacts, 'diagnostics.jsonl')
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'reward-source.jsonl')
const [{ setupHatchWorker, nativeHatchDuration }, { ErrorCode }] = await Promise.all([
    import('./hatching-workers-current-fixture.js'),
    import('../src/error-codes.js'),
])

test('current worker fixture really selects trusted Sandbox under the normal-default Game factory', () => {
    const f = setupHatchWorker('hatch-worker-current-profile-identity')
    try {
        assert.deepEqual(f.state().starterProfile, { schemaVersion: 1, mode: 'sandbox', clientVersion: '1.0.0' })
        assert.equal(f.state().starterProfile.mode, 'sandbox')
    } finally {
        f.close()
    }
})

test('current BuildLocate,6532 worker and6574/6576 cards hatch ordinary20004001 using current native duration and actual6111 reward', () => {
    const f = setupHatchWorker('hatch-worker-current-claim')
    try {
        const build = f.build()
        assert(Number.isSafeInteger(build.guid) && build.guid > 0)
        assert.equal(build.build_id, 30231)
        assert(f.located.some((packet) => packet.id === 6105))
        const stationed = f.station()
        assert(
            stationed.some(
                (packet) =>
                    packet.id === 6102 &&
                    packet.data.home_builds.some((row) => row.guid === build.guid && row.station_pet_guid === f.worker),
            ),
        )
        assert.equal(f.state().pets.find((row) => row.guid === f.worker).capacity_id, 5001)
        const expected = nativeHatchDuration(f),
            card = f.amount(1000001),
            packets = f.start(),
            job = f.jobs()[0]
        assert.equal(job.seconds, expected.seconds)
        assert(job.seconds < expected.base)
        assert.equal(f.amount(1000001), card - 1)
        assert(packets.findIndex((packet) => packet.id === 6102) < packets.findIndex((packet) => packet.id === 6506))
        assert.equal(f.state().pets.find((row) => row.guid === f.worker).work_status, 2)
        const selected = f.state().eggOutcomes[f.eggIds[0]],
            claim = { guid: build.guid, product_guids: [job.guid] }
        f.advance(job.seconds - 1)
        assert.throws(
            () => f.call('ProductFinish', claim),
            (error) =>
                error.code === ErrorCode.InvalidArgument && /No finished production available/.test(error.message),
        )
        f.advance(1)
        const before = f.state().pets.length,
            response = f.call('ProductFinish', claim).find((packet) => packet.id === 6111).data
        const reward = response.reward.rewards.find((row) => row.itemtype === 5)
        assert(reward)
        assert.equal(f.state().pets.length, before + 1)
        assert.equal(f.state().pets.find((row) => row.guid === reward.guid).config_id, selected)
        assert.equal(f.state().pets.find((row) => row.guid === f.worker).work_status, 1)
        assert.equal(f.jobs().length, 0)
        assert.deepEqual(
            f.call('ProductFinish', claim).find((packet) => packet.id === 6111).data.reward.rewards ?? [],
            [],
        )
        assert.equal(f.state().pets.length, before + 1)
        fs.writeFileSync(
            path.join(artifacts, 'duration.json'),
            JSON.stringify({ buildGuid: build.guid, worker: f.worker, expected, selected, pet: reward.guid }, null, 2),
        )
    } finally {
        f.close()
    }
})

test('6111 uses the card binding to locate a hatch but only a matching delivery proves the claim', async () => {
    const { hatchProductReceipt } = await import('../src/hatch-effects.js')
    const receipt = { buildGuid: 18, eggGuid: 4, productGuid: 21, petGuid: '801', petId: 500023, triggered: [7] }
    const state = {
        hatchCardReceipts: { '18:21': { build_guid: 18, product_guid: 21, egg_guid: 4, status: 'claimed' } },
        hatchReceipts: {
            get '18:3'() {
                assert.fail('should not inspect unrelated hatch history')
            },
            '18:4': receipt,
        },
    }
    assert.equal(hatchProductReceipt(state, 18, 21), receipt)
    state.hatchReceipts['18:4'] = { ...receipt, productGuid: 20 }
    assert.equal(hatchProductReceipt(state, 18, 21), null)
    delete state.hatchReceipts['18:4']
    assert.equal(hatchProductReceipt(state, 18, 21), null)
    assert.equal(hatchProductReceipt({ hatchReceipts: { '18:4': receipt } }, 18, 21), receipt)
})

test('6112 cannot undo a finished hatch when the confirmation arrives at the deadline', () => {
    const f = setupHatchWorker('hatch-cancel-after-finish', 500064)
    try {
        f.start()
        f.start(f.eggIds[1])
        const [first, second] = f.jobs()
        const paid = f.amount(1000001)
        const guid = f.build().guid
        const request = { guid, product_guids: [first.guid] }
        // No intervening tick. The last published phase still says running.
        f.advance(first.start + first.seconds - f.now(), false)
        assert.equal(f.jobs()[0].reportedPhase, 2)
        assert.throws(() => f.call('ProductCancel', request), { code: ErrorCode.PetEggHatchStateFinish })
        assert.equal(f.state().hatchCardReceipts[first.hatch_card.receipt_key].status, 'queued')
        assert.deepEqual(
            f.jobs().map((j) => j.guid),
            [first.guid, second.guid],
        )
        const reward = f.call('ProductFinish', request).find((p) => p.id === 6111).data.reward.rewards
        assert.equal(reward.length, 1)
        assert.equal(reward[0].itemid, first.petId)
        assert.equal(f.state().hatchCardReceipts[first.hatch_card.receipt_key].status, 'claimed')
        const retried = f.call('ProductFinish', request).find((p) => p.id === 6111).data
        assert.deepEqual(retried.reward.rewards, [])
        f.call('ProductCancel', { guid, product_guids: [second.guid] })
        assert.equal(f.state().hatchCardReceipts[second.hatch_card.receipt_key].status, 'cancelled')
        assert.equal(f.state().petEggs.find((e) => e.guid === second.eggGuid).hatch_state, 0)
        assert.equal(f.amount(1000001), paid)
    } finally {
        f.close()
    }
})

test('6506 grade 45 incubation reaches 6111 on the exact second shown by the client', () => {
    const f = setupHatchWorker('hatch-worker-float-boundary', 500064)
    try {
        const talent = f.tables.find('pet_home_talent', 500064)
        assert.equal(talent.laborScoreLimit, '35#50')
        f.store.transact(f.session.id, 0, (state) => {
            const helper = state.pets.find((p) => p.guid === f.worker)
            Object.assign(
                helper.labor_infos.find((row) => row.labor_id === 9),
                { labor_grade: 45, upper_labor_grade: 45 },
            )
        })
        f.station()
        const expected = nativeHatchDuration(f)
        assert.equal(expected.seconds, 8621 - expected.fixed)
        const packets = f.start()
        const buildGuid = f.build().guid
        const building = packets.find((p) => p.id === 6102).data.home_builds.find((b) => b.guid === buildGuid)
        const slot = building.hatch.hatch_infos[0]
        assert.equal(building.product[0].state, 2)
        assert.equal(building.product[0].state, slot.state)
        const request = { guid: building.guid, product_guids: [f.jobs()[0].guid] }
        f.advance(expected.seconds - 1)
        assert.throws(() => f.call('ProductFinish', request), /No finished production available/)
        const finished = f.advance(1).find((packet) => packet.id === 6102)
        const ready = f.protocol
            .decode(f.protocol.byId.get(6102).rsp, finished.payload)
            .home_builds.find((row) => row.guid === buildGuid)
        assert.equal(ready.product[0].state, 3)
        assert.equal(ready.product[0].state, ready.hatch.hatch_infos[0].state)
        const result = f.call('ProductFinish', request).find((p) => p.id === 6111).data
        assert.equal(result.reward.rewards.filter((row) => row.itemtype === 5).length, 1)
        assert.equal(slot.finish_time, f.now())
        assert.equal(slot.finish_time - slot.start_time, expected.seconds)
        assert.equal(f.jobs().length, 0)
    } finally {
        f.close()
    }
})

test('unchanged incubation skips production reviews but wakes for the next egg and a worker change', async () => {
    const f = setupHatchWorker('hatch-worker-stable-queue')
    const { configuration } = await import('../src/config.js')
    const { householdChecks } = await import('../src/household-memo.js')
    const { productionWorkPolicy, homeAutomationPolicy } = configuration()
    const review = f.game.reviewProduction.bind(f.game)
    let passes = 0
    f.game.productionWorkPolicy = productionWorkPolicy
    f.game.homeAutomationPolicy = homeAutomationPolicy
    f.game.reviewProduction = (...args) => {
        passes++
        return review(...args)
    }
    const send = (operate) => f.call('GamePause', { operate, game_time: String(f.now()) })
    try {
        // Two jobs must stay above the fatigue boundary for this timing test.
        f.store.transact(f.session.id, 0, (state) => {
            state.pets.find((p) => p.guid === f.worker).satiety_val = 100
        })
        f.station()
        f.start()
        f.start(f.eggIds[1])
        assert.deepEqual(
            f.build().product.map((row) => row.state),
            [2, 1],
        )
        const seconds = f.jobs()[0].seconds
        // The first fraction spent changes the displayed integer. Measure
        // the next genuinely unchanged second after that required update.
        const worker = () => f.state().pets.find((p) => p.guid === f.worker)
        const initial = worker().satiety_val
        assert(f.advance(1).some((packet) => packet.id === 6517))
        assert.equal(worker().satiety_val, initial - 1)
        send(true)
        send(false)
        assert(passes > 0)
        passes = 0
        f.advance(1)
        send(true)
        assert.equal(passes, 0)
        const checkpoint = structuredClone(f.state().home.productionWork)
        const progress = checkpoint.jobs[f.jobs()[0].workEpoch].progress
        assert.equal(BigInt(progress.n) * BigInt(seconds), 2n * BigInt(progress.d))
        householdChecks.verify = true
        send(false)
        assert(passes > 0)
        assert.deepEqual(f.state().home.productionWork, checkpoint)
        householdChecks.verify = false
        const packets = f.advance(seconds - 2)
        assert(packets.some((p) => p.id === 6518))
        assert.equal(worker().satiety_val, initial - 50)
        assert.deepEqual(
            f.build().product.map((row) => row.state),
            [3, 2],
        )
        assert.deepEqual(
            f.build().hatch.hatch_infos.map((slot) => slot.state),
            [3, 2],
        )
        f.station('0')
        // Unpinning keeps an eligible helper in the hub. Free dispatch can
        // immediately use it again while the second egg is running.
        assert.equal(f.state().home.automation.free[f.build().guid], f.worker)
        assert.equal(f.jobs()[1].seconds, seconds)
        f.call('PetStationInHomeHub', { type: 1, pet_guid: f.worker })
        assert.equal(f.build().station_pet_guid, '0')
        assert.deepEqual(
            f.jobs().map((job) => job.seconds),
            [seconds, 18000],
        )
    } finally {
        householdChecks.verify = false
        f.close()
    }
})

test('6513 keeps a simultaneous hatch completion in the 6518 deletion update', () => {
    const f = setupHatchWorker('release-and-incubation')
    try {
        f.start()
        f.advance(f.jobs()[0].seconds, false)
        const [finished, idle] = f.eggIds
        const packets = f.call('DelEgg', { egg_list: [idle] })
        const delta = packets.find((packet) => packet.id === 6518).data.egg_infos
        assert.deepEqual(delta.guid, [idle])
        assert.equal(delta.eggs.find((row) => row.guid === finished).hatch_state, 3)
        assert.equal(f.state().petEggs.find((row) => row.guid === finished).hatch_state, 3)
    } finally {
        f.close()
    }
})

test('6532 refreshes waiting eggs as well as the active slot and 6112 keeps their payment and clock separate', async () => {
    const f = setupHatchWorker('hatch-live-queue-projection', 500064)
    try {
        const { configuration } = await import('../src/config.js')
        const { productionWorkPolicy, homeAutomationPolicy } = configuration()
        Object.assign(f.game, { productionWorkPolicy, homeAutomationPolicy })
        f.store.transact(f.session.id, 0, (state) => {
            const pet = state.pets.find((p) => p.guid === f.worker)
            Object.assign(pet, { satiety_val: 100, labor_infos: [{ labor_id: 9, labor_grade: 45 }], talent_id: [] })
        })
        f.start()
        f.start(f.eggIds[1])
        f.start(f.eggIds[2])
        const original = f.jobs()
        const selected = f.state().eggOutcomes[f.eggIds[1]]
        const cost = f.amount(1000001)
        f.advance(original[0].seconds / 2, false)
        const packets = f.station()
        const duration = nativeHatchDuration(f).seconds
        assert(duration < original[0].seconds)
        const firstEnd = f.now() + Math.ceil(duration / 2)
        const ends = [firstEnd, firstEnd + duration, firstEnd + duration * 2]
        const build = packets
            .filter((p) => p.id === 6102)
            .flatMap((p) => p.data.home_builds)
            .find((b) => b.guid === f.build().guid)
        assert(build)
        assert.deepEqual(
            build.product.map((row) => row.total_finish_time),
            ends,
        )
        assert.deepEqual(
            build.hatch.hatch_infos.map((row) => row.finish_time),
            ends,
        )
        assert.deepEqual(
            build.hatch.hatch_infos.map((row) => row.state),
            [2, 1, 1],
        )
        assert.equal(f.state().pets.find((p) => p.guid === f.worker).satiety_val, 100)
        f.call('ProductCancel', { guid: build.guid, product_guids: [original[1].guid] })
        assert.equal(f.amount(1000001), cost)
        assert.equal(f.state().eggOutcomes[f.eggIds[1]], selected)
        assert.deepEqual(
            f.build().product.map((row) => row.total_finish_time),
            ends.slice(0, 2),
        )
        f.advance(ends[1] - f.now())
        assert.deepEqual(
            f.build().hatch.hatch_infos.map((row) => row.state),
            [3, 3],
        )
        assert.equal(f.state().pets.find((p) => p.guid === f.worker).satiety_val, 25)
        const claimed = f.call('ProductFinish', { guid: build.guid, is_all: true }).find((p) => p.id === 6111)
        assert.equal(claimed.data.reward.rewards.filter((r) => r.itemtype === 5).length, 2)
        assert.equal(f.jobs().length, 0)
    } finally {
        f.close()
    }
})
test('6532 publishes one continuous hatch schedule across a retained unpaid egg and a new assisted job', async () => {
    const f = setupHatchWorker('hatch-worker-cutover', 500064)
    try {
        f.store.transact(f.session.id, 0, (state) => {
            const pet = state.pets.find((p) => p.guid === f.worker)
            Object.assign(pet, { satiety_val: 100, labor_infos: [{ labor_id: 9, labor_grade: 45 }], talent_id: [] })
        })
        f.start()
        const build = f.build().guid
        // A genuine pre-accounting job has no hatch configuration stamp.
        f.store.transact(f.session.id, 0, (s) => {
            delete s.home.productionJobs[build][0].hatchConfigId
        })
        f.advance(9000, false)
        const { configuration } = await import('../src/config.js')
        f.game.productionWorkPolicy = configuration().productionWorkPolicy
        f.start(f.eggIds[1])
        const before = f.amount(1000001)
        const response = f.station()
        const published = response
            .filter((p) => p.id === 6102)
            .flatMap((p) => p.data.home_builds)
            .find((b) => b.guid === build)
        const [old, waiting] = published.product
        const seconds = nativeHatchDuration(f).seconds
        assert.equal(old.finish_time, f.now() + Math.ceil(seconds / 2))
        assert.equal(waiting.start_time, old.finish_time)
        assert.equal(waiting.total_finish_time, old.finish_time + seconds)
        assert.equal(f.jobs()[0].workEpoch, undefined)
        f.advance(old.finish_time - f.now())
        assert.equal(f.state().pets.find((p) => p.guid === f.worker).satiety_val, 100)
        assert.deepEqual(
            f.build().hatch.hatch_infos.map((o) => o.state),
            [3, 2],
        )
        f.advance(seconds, false)
        f.call('ProductFinish', { guid: build, is_all: true })
        assert.equal(f.jobs().length, 0)
        assert.equal(f.state().pets.find((p) => p.guid === f.worker).satiety_val, 50)
        assert.equal(f.amount(1000001), before)
    } finally {
        f.close()
    }
})
test('current helper replacement preserves elapsed work and queue; cancellation retains selected species', () => {
    const f = setupHatchWorker('hatch-worker-current-retime')
    try {
        f.start()
        f.start(f.eggIds[1])
        const original = f.jobs()[0],
            selected = f.state().eggOutcomes[f.eggIds[0]]
        f.advance(Math.floor(original.seconds / 2))
        f.station()
        const shortened = f.jobs()[0]
        assert.equal(shortened.seconds, nativeHatchDuration(f).seconds)
        assert(Math.abs((f.now() - shortened.start) / shortened.seconds - 0.5) < 0.001)
        assert.equal(f.jobs()[1].start, shortened.start + shortened.seconds)
        f.station('0')
        const restored = f.jobs()[0]
        assert.equal(restored.seconds, 18000)
        assert(Math.abs((f.now() - restored.start) / restored.seconds - 0.5) < 0.001)
        f.call('ProductCancel', { guid: f.build().guid, product_guids: [restored.guid] })
        assert.equal(f.state().eggOutcomes[f.eggIds[0]], selected)
        f.start(f.eggIds[0])
        assert.equal(f.state().eggOutcomes[f.eggIds[0]], selected)
    } finally {
        f.close()
    }
})

test('current fatigue changes labor component without inventing old fire-egg fixed seconds', () => {
    const f = setupHatchWorker('hatch-worker-current-fatigue')
    try {
        f.station()
        const fed = nativeHatchDuration(f)
        f.store.transact(f.session.id, 0, (state) => {
            state.pets.find((p) => p.guid === f.worker).satiety_val = 9
        })
        const tired = nativeHatchDuration(f)
        assert(tired.seconds > fed.seconds)
        assert.equal(tired.fixed, fed.fixed)
        f.start()
        assert.equal(f.jobs()[0].seconds, tired.seconds)
    } finally {
        f.close()
    }
})

test('actual6506 ACK encoding failure rolls back card,worker,egg,queue and sampled outcome', () => {
    const f = setupHatchWorker('hatch-worker-current-codec')
    try {
        f.station()
        const request = f.frame('HatchPetEgg', { build_guid: f.build().guid, egg_guid: f.eggIds[0] }),
            before = f.raw(),
            encode = f.protocol.encode,
            target = f.protocol.byId.get(6506).rsp
        let calls = 0
        f.protocol.encode = function (type, data) {
            if (type === target) {
                calls++
                throw Error('current-hatch-worker-codec')
            }
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => f.dispatch(request), /current-hatch-worker-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.equal(calls, 1)
        assert.deepEqual(f.raw(), before)
        f.dispatch(request)
        assert.equal(f.jobs().length, 1)
    } finally {
        f.close()
    }
})

test('current Lua strict fatigue boundary accepts full efficiency at10 and11 while9 is tired', () => {
    const rows = []
    for (const satiety of [9, 10, 11]) {
        const f = setupHatchWorker('hatch-worker-current-boundary-' + satiety)
        try {
            assert.equal(Number(f.tables.get('game').find((row) => row.title === 'PET_HOME_TIRED_SATIETY').value), 10)
            f.station()
            f.store.transact(f.session.id, 0, (state) => {
                // Talents are drawn for every new pet and also change the duration.
                Object.assign(
                    state.pets.find((p) => p.guid === f.worker),
                    { satiety_val: satiety, talent_id: [] },
                )
            })
            const expected = nativeHatchDuration(f)
            f.start()
            rows.push({ satiety, expected: expected.seconds, actual: f.jobs()[0].seconds, reference: expected })
        } finally {
            f.close()
        }
    }
    fs.writeFileSync(path.join(artifacts, 'fatigue-boundary.json'), JSON.stringify(rows, null, 2))
    assert.deepEqual(
        rows.map((row) => row.actual),
        rows.map((row) => row.expected),
    )
    assert(rows[0].actual > rows[1].actual)
    assert.equal(rows[1].actual, rows[2].actual)
})

test('old6507 is not current Lua6111 and 6506 validates the six-claim counter before charging even on requeue', () => {
    const f = setupHatchWorker('hatch-worker-current-pending')
    try {
        assert.equal(f.protocol.byId.has(6507), false)
        const before = f.raw()
        assert.throws(
            () => f.game.dispatch(f.session, { id: 6507, seq: 900, payload: Buffer.alloc(0) }),
            (error) => error.code === ErrorCode.InvalidProtoID,
        )
        assert.deepEqual(f.raw(), before)
        f.grant([{ itemtype: 14, itemid: 40003007, itemnum: 1 }])
        const egg = f.state().petEggs.find((row) => row.configid === 40003007),
            pending = f.raw(),
            card = f.amount(1000001)
        // Keep the pre-debit refusal for a truly unsupported combination.
        const find = f.tables.find.bind(f.tables)
        f.tables.find = (table, id, ...args) => {
            const row = find(table, id, ...args)
            return table === 'egg_poolitem' && id === egg.configid ? { ...row, guaranteegrouprule: '101|102|201' } : row
        }
        try {
            assert.throws(() => f.start(egg.guid), { code: ErrorCode.FunctionClosed })
        } finally {
            f.tables.find = find
        }
        assert.deepEqual(f.raw(), pending)
        assert.equal(f.amount(1000001), card)
        const setMisses = (misses) =>
            f.store.transact(f.session.id, 0, (s) => {
                s.hatchGuarantees = { version: 1, rules: { 4001: { misses } } }
            })
        const rejected = () => {
            const prior = f.raw()
            assert.throws(() => f.start(egg.guid), {
                code: ErrorCode.GameConfig,
                message: /Invalid saved hatch guarantee counter/,
            })
            assert.deepEqual(f.raw(), prior)
        }
        setMisses(6)
        rejected()
        setMisses(5)
        f.start(egg.guid)
        assert.equal(f.amount(1000001), card - 1)
        assert.equal(f.state().hatchGuarantees.rules[4001].misses, 5)
        const job = f.jobs()[0]
        f.call('ProductCancel', { guid: f.build().guid, product_guids: [job.guid] })
        setMisses(6)
        rejected()
        assert.equal(f.amount(1000001), card - 1)
        assert.equal(f.state().eggOutcomes[egg.guid], job.petId)
    } finally {
        f.close()
    }
})
