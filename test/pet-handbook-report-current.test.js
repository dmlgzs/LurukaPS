import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { createGMRunner } from '../src/handlers/gm.js'
import { createPets } from '../src/pets.js'
import { seedPlayer, Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import {
    observePermanentPetAcquisition,
    withPetAcquisitionRequest,
    PetAcquisitionSource,
} from '../src/pet-acquisition-context.js'
import { captureHandbookUpdates, settlePetHandbookReports } from '../src/pet-handbook-report.js'
import { grantRewards } from '../src/rewards.js'
import { petHandbookSnapshot } from '../src/pet-handbook.js'
import { setup as hatchFixture, start as startHatch } from './hatching-workers-fixture.js'

const decode = (f, p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
const reports = (f, packets) => packets.filter((p) => p.id === 11023).map((p) => decode(f, p))
const count = (f, id) => f.state().petHandbook?.[id]?.report_reward_times ?? 0
const catalogInfo = (f, packets, id) =>
    packets
        .filter((p) => p.id === f.protocol.byName.get('CSProtoPetHandbookInfoSync').id)
        .flatMap((p) => decode(f, p).infos)
        .find((row) => row.pet_id === id)
const xp = (f) => {
    const basic = f.state().player.basic_info
    return (
        basic.exp +
        f.tables
            .get('player_level')
            .filter((r) => r.id < basic.lv)
            .reduce((n, r) => n + r.exp, 0)
    )
}

test('11023 settles interleaved gains in GUID order with one roster pass and preserves pending deliveries', () => {
    const tables = new Tables(configuration().tables)
    const state = seedPlayer(tables, 1, 'report-batch')
    const [a, b] = createPets(tables, state, 500001, 2, 1001, () => 0)
    const [c] = createPets(tables, state, 500002, 1, 1001, () => 0)
    const pending = Object.freeze([{ pet_id: 500004 }])
    state.petHandbookReportPending = pending
    const roster = state.pets
    let scans = 0
    Object.defineProperty(roster, Symbol.iterator, {
        value() {
            scans++
            return Array.prototype.values.call(this)
        },
    })
    withPetAcquisitionRequest(() => {
        for (const pet of [a, c, a, b]) observePermanentPetAcquisition(state, pet, PetAcquisitionSource.GM)
        assert.equal(settlePetHandbookReports(tables, state), true)
        assert.equal(settlePetHandbookReports(tables, state), false)
    })
    assert.equal(scans, 1)
    assert.equal(state.petHandbookReportPending[0], pending[0])
    assert.deepEqual(
        state.petHandbookReportPending
            .slice(1)
            .map((r) => [r.pet_guid, r.report_reward_times, r.reward.rewards[0].itemnum]),
        [
            [a.guid, 1, 100],
            [c.guid, 1, 100],
            [b.guid, 2, 50],
        ],
    )
    assert.deepEqual(state.petHandbookDirtyIds, [500001, 500002])
    assert.equal(state.petHandbook[500001].obtain_count, 2)
})

test('current GM and ordinary acquisitions pay indexed handbook reports, rollback, cap, and retain offline notices without old-inventory backfill', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handbook-report-current-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'handbook-report-current'
    let f = petModelFixture(name, file)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            createPets(f.tables, s, 500002, 1)
        })
        f.call('MultiCampaignPlayerLoaded')
        assert.equal(count(f, 500002), 0, 'loading old owned instances never fabricates new report history')
        const originalXp = xp(f),
            entry = f.protocol.byName.get('CSProtoGMCommand'),
            frame = {
                id: entry.id,
                seq: 60000,
                payload: f.protocol.encode(entry.req, modelCommand('give', [5, 500001, 1])),
            }
        const first = f.game.dispatch(f.session, frame)
        assert.deepEqual(
            reports(f, first).map((r) => [r.pet_id, r.report_reward_times, r.reward.rewards[0].itemnum]),
            [[500001, 1, 100]],
        )
        const reportAt = first.findIndex((p) => p.id === 11023),
            petAt = first.findIndex((p) => p.id === 6517),
            ackAt = first.findIndex((p) => p.id === entry.id)
        assert(reportAt >= 0 && reportAt < petAt && petAt < ackAt)
        assert.equal(xp(f) - originalXp, 100)
        assert.equal(
            catalogInfo(f, first, 500001).obtain_count,
            1,
            'current catalog reads acquisition count separately from paid report count',
        )
        assert.equal(catalogInfo(f, first, 500001).source, 6, 'current Lua source enum identifies the GM producer')
        f.call('MultiCampaignPlayerLoaded')
        assert.equal(count(f, 500001), 1, 'a synchronization request without new acquisition does not pay again')
        assert.equal(xp(f) - originalXp, 100)
        const before = structuredClone(f.state()),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            saved = sql(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(11023).rsp) throw Error('report-codec-failure')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('GMCommand', modelCommand('give', [5, 500001, 1])), /report-codec-failure/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        const second = f.call('GMCommand', modelCommand('give', [5, 500001, 1]))
        assert.equal(reports(f, second)[0].reward.rewards[0].itemnum, 50)
        const cappedPackets = f.call('GMCommand', modelCommand('give', [5, 500001, 4])),
            capped = reports(f, cappedPackets)
        assert.deepEqual(
            capped.map((r) => r.report_reward_times),
            [3, 4, 5],
        )
        assert.equal(count(f, 500001), 5)
        assert.equal(
            catalogInfo(f, cappedPackets, 500001).obtain_count,
            6,
            'obtaining another pet still advances after report payments are capped',
        )
        assert.equal(f.state().petHandbook[500001].obtain_count, 6)
        assert.equal(xp(f) - originalXp, 300, 'sixth actual acquisition adds a pet but no sixth report payment')
        assert.equal(f.tables.find('pet', 500297).iconographyreporttimes, 0)
        const beforeNoReport = xp(f),
            noReport = f.call('GMCommand', modelCommand('give', [5, 500297, 1]))
        assert.equal(reports(f, noReport).length, 0)
        assert.equal(
            catalogInfo(f, noReport, 500297).obtain_count,
            1,
            'a catalog species with no report rewards still has acquisition history',
        )
        assert.equal(catalogInfo(f, noReport, 500297).source, 6)
        assert.equal(count(f, 500297), 0)
        assert.equal(xp(f), beforeNoReport)

        // The actual offline admin implementation uses this runner in its own
        // Store transaction, without Game.dispatch or an online client context.
        f.store.transact(f.session.id, 0, (s) => {
            s.world.client_loaded = false
            createGMRunner().run({ state: s, tables: f.tables, now: 1800000000, push() {}, pushBefore() {} }, [
                modelCommand('give', [5, 500004, 1]),
            ])
        })
        assert.equal(count(f, 500004), 1)
        assert.equal(f.state().petHandbook[500004].obtain_count, 1)
        assert.equal(f.state().petHandbook[500004].source, 6)
        assert.equal(f.state().petHandbookReportPending.length, 1)
        f.store.close()
        f = petModelFixture(name, file)
        assert.equal(count(f, 500001), 5)
        assert.equal(count(f, 500004), 1)
        assert.equal(catalogInfo(f, f.entryPackets, 500001).obtain_count, 6)
        const legacy = structuredClone(f.state())
        delete legacy.petHandbook[500001].obtain_count
        const legacyBefore = structuredClone(legacy)
        assert.equal(
            petHandbookSnapshot(legacy).infos.find((row) => row.pet_id === 500001).obtain_count,
            5,
            'existing paid reports prove a lower bound, not an invented old bag count',
        )
        assert.deepEqual(legacy, legacyBefore)
        const malformed = { unknown: true }
        f.store.transact(f.session.id, 0, (state) => {
            state.petHandbook[500001].obtain_count = structuredClone(malformed)
            state.petHandbook[500001].source = 99
        })
        const corrupted = structuredClone(f.state()),
            projected = petHandbookSnapshot(corrupted).infos.find((row) => row.pet_id === 500001),
            corruptedBefore = f.state(),
            petCount = f.state().pets.length,
            paidBeforeMalformed = xp(f)
        assert.equal(projected.obtain_count, 5)
        assert.equal(projected.source, 0)
        assert.deepEqual(corrupted, corruptedBefore, 'optional malformed history is not rewritten by a snapshot')
        const stillGranted = f.call('GMCommand', modelCommand('give', [5, 500001, 1]))
        assert.equal(f.state().pets.length, petCount + 1, 'unknown optional obtain history does not reject the pet')
        assert.equal(reports(f, stillGranted).length, 0)
        assert.equal(xp(f), paidBeforeMalformed)
        assert.deepEqual(f.state().petHandbook[500001].obtain_count, malformed)
        assert.equal(catalogInfo(f, stillGranted, 500001).obtain_count, 5)
        assert.equal(catalogInfo(f, stillGranted, 500001).source, 6, 'a new proven operation supplies its own source')
        const paidBeforeLoading = xp(f),
            loaded = f.call('MultiCampaignPlayerLoaded')
        assert.deepEqual(
            reports(f, loaded).map((r) => r.pet_id),
            [500004],
        )
        const [queued] = reports(f, loaded)
        assert.equal(queued.reward.src, 105)
        assert.equal(queued.reward.rewards[0].display_items[0].itemnum, 100)
        assert.equal(xp(f), paidBeforeLoading, 'releasing an offline notification never grants a second reward')
        assert.equal(reports(f, f.call('MultiCampaignPlayerLoaded')).length, 0)
        // Exercise the common ordinary reward API under a real runtime lease;
        // this is not a replay of a whole task storyline.
        const { withPetAcquisitionRequest } = await import('../src/pet-acquisition-context.js')
        const { settlePetHandbookReports } = await import('../src/pet-handbook-report.js')
        f.store.transact(f.session.id, 0, (s) =>
            withPetAcquisitionRequest(() => {
                grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500007, itemnum: 1 }])
                settlePetHandbookReports(f.tables, s)
            }),
        )
        assert.equal(count(f, 500007), 1)
        const ordinary = f.call('MultiCampaignPlayerLoaded')
        assert.equal(reports(f, ordinary)[0].pet_id, 500007)
        assert.equal(catalogInfo(f, ordinary, 500007).obtain_count, 1)
        assert.equal(catalogInfo(f, ordinary, 500007).source, 4)
        const evo = f.state().pets.find((p) => p.config_id === 500002),
            rule = f.tables.get('pet_rank').find((r) => r.petId === 500002)
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === evo.guid).lv = rule.levelNeed
        })
        const evolved = f.call('RankUpPet', { u64: evo.guid }),
            report = reports(f, evolved)[0]
        assert.equal(report.pet_id, rule.nextPetId)
        assert.equal(report.pet_guid, evo.guid, 'evolution retains the actual owned identity')
        assert.equal(count(f, rule.nextPetId), 1)
        assert.equal(catalogInfo(f, evolved, rule.nextPetId).obtain_count, 1)
        assert.equal(catalogInfo(f, evolved, rule.nextPetId).source, 3)
    } finally {
        f.store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('capture report projection isolates the exact new instance and preserves the settled rows', () => {
    const caught = { petId: 500035, guid: '144158259494593010', previousReports: 2 }
    const report = { pet_guid: caught.guid, pet_id: caught.petId, report_reward_times: 3 }
    const row = Object.freeze({ pet_id: caught.petId, report_reward_times: 3, obtain_count: 3 })
    const another = { pet_id: 500001, report_reward_times: 1 }
    const book = { infos: [another, row] }
    const stale = { ...report, pet_guid: '144158259494593011' }
    assert.equal(captureHandbookUpdates(caught, book, [stale]), undefined)
    assert.equal(captureHandbookUpdates(caught, book, []), undefined)
    assert.equal(captureHandbookUpdates({ ...caught, previousReports: 3 }, book, [report]), undefined)
    const split = captureHandbookUpdates(caught, book, [stale, report])
    assert.deepEqual(split.acquired.infos, [another, { ...row, report_reward_times: 2 }])
    assert.deepEqual(split.paid.infos, [row])
    assert.deepEqual(book.infos, [another, row])
})

test('current real capture counts once and publishes the instance and both report stages before the catch callback', () => {
    const f = petModelFixture('handbook-report-capture'),
        target = '216172782119884241',
        cardId = 1000002
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('MultiCampaignPlayerLoaded')
        f.call('GMCommand', modelCommand('give', [3, cardId, 1]))
        f.call('GMCommand', modelCommand('give', [5, 500399, 1]))
        const row = f.tables.find('worldmap_100', 6100433),
            manager = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            [x, y, z] = row.position.split('|').map((v) => Math.round(Number(v) * 100))
        f.call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        f.call('GetCatchPetInfo', { tar_id: [target], day_weather: 0 })
        const card = f.call('CatchPetCard', { is_create: true, item_id: cardId, client_param: '1' }),
            reservation = decode(
                f,
                card.find((p) => p.id === f.protocol.byName.get('CSProtoCatchPetCard').id),
            ),
            request = { tar_id: target, item_id: cardId, catch_key: reservation.catch_key }
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        let stage = 0
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11020).rsp && ++stage === 2) throw Error('paid handbook sync failed')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('CatchPet', request), /paid handbook sync failed/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.protocol.encode = encode
        }
        const caught = f.call('CatchPet', request),
            report = reports(f, caught)[0]
        assert(report)
        assert.equal(count(f, report.pet_id), 1)
        assert.equal(report.reward.src, 105)
        const [xpCard] = report.reward.rewards
        assert.deepEqual(
            [xpCard.itemtype, xpCard.itemid, xpCard.itemnum, xpCard.sort_arg1, xpCard.sort_arg2],
            [10, 10, 100, 2, 0],
        )
        assert.equal(xpCard.display_items.length, 1)
        const [detail] = xpCard.display_items
        assert.deepEqual(
            [detail.itemtype, detail.itemid, detail.itemnum, detail.sort_arg1, detail.sort_arg2],
            [10, 10, 100, 2, 0],
        )
        assert.deepEqual(detail.display_items, [])
        assert.equal(catalogInfo(f, caught, report.pet_id).obtain_count, 1)
        assert.equal(catalogInfo(f, caught, report.pet_id).source, 1)
        assert.equal(report.pet_guid, f.state().petCaptureResults[target].guid)
        const gained = decode(
            f,
            caught.find((p) => p.id === 6517),
        )
        assert.deepEqual(gained.record_pets, [report.pet_id])
        assert.ok(gained.pet_infos.pets.some((row) => row.guid === report.pet_guid))
        assert.ok(f.state().recordPets.includes(500399))
        // 20261212034611 lines 142–148 resolve the earlier provisional order.
        const sequence = caught.filter((p) => [6517, 11020, 11023, 5008, 10714].includes(p.id))
        assert.deepEqual(
            sequence.map((p) => p.id),
            [6517, 11020, 11023, 11020, 5008, 10714],
        )
        const beforePay = decode(f, sequence[1]).infos.find((r) => r.pet_id === report.pet_id)
        const paid = decode(f, sequence[3]).infos
        assert.equal(beforePay.report_reward_times, 0)
        assert.deepEqual(paid, [{ ...beforePay, report_reward_times: 1 }])
        assert.equal(decode(f, sequence[5]).guid, report.pet_guid)
        const replay = f.call('CatchPet', request)
        assert.equal(reports(f, replay).length, 0)
        assert.ok(!replay.some((p) => p.id === 11020 || p.id === 6517))
        assert.equal(count(f, report.pet_id), 1)
    } finally {
        f.store.close()
    }
})

test('current hatch claim counts the actual created species once and duplicate claims do not repay reports', () => {
    const f = hatchFixture()
    try {
        f.call('MultiCampaignPlayerLoaded')
        f.call('GMCommand', modelCommand('give', [3, 1000002, 1]))
        f.call('SetEggCatchCard', { egg_guid: 1, catch_card_id: 1000002 })
        startHatch(f, 1)
        const job = f.state().home.productionJobs[18][0],
            request = { guid: 18, product_guids: [job.guid] }
        f.advance(job.seconds)
        const claimed = f.call('ProductFinish', request),
            report = claimed.find((p) => p.id === 11023)?.data
        assert(report)
        assert.equal(report.pet_id, f.state().hatchReceipts['18:1'].petId)
        assert.equal(count(f, report.pet_id), 1)
        assert.equal(claimed.findIndex((p) => p.id === 11023) < claimed.findIndex((p) => p.id === 6517), true)
        const info = claimed
            .find((p) => p.id === f.game.protocol.byName.get('CSProtoPetHandbookInfoSync').id)
            .data.infos.find((row) => row.pet_id === report.pet_id)
        assert.equal(info.obtain_count, 1)
        assert.equal(info.source, 2)
        assert(!f.call('ProductFinish', request).some((p) => p.id === 11023))
        assert.equal(count(f, report.pet_id), 1)
    } finally {
        f.close()
    }
})
