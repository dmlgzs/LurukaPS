import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { createGMRunner } from '../src/handlers/gm.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { setup as hatchFixture, start as startHatch } from './hatching-workers-fixture.js'

const decode = (f, p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
const reports = (f, packets) => packets.filter((p) => p.id === 11023).map((p) => decode(f, p))
const count = (f, id) => f.state().petHandbook?.[id]?.report_reward_times ?? 0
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
        const capped = reports(f, f.call('GMCommand', modelCommand('give', [5, 500001, 4])))
        assert.deepEqual(
            capped.map((r) => r.report_reward_times),
            [3, 4, 5],
        )
        assert.equal(count(f, 500001), 5)
        assert.equal(xp(f) - originalXp, 300, 'sixth actual acquisition adds a pet but no sixth report payment')

        // The actual offline admin implementation uses this runner in its own
        // Store transaction, without Game.dispatch or an online client context.
        f.store.transact(f.session.id, 0, (s) => {
            s.world.client_loaded = false
            createGMRunner().run({ state: s, tables: f.tables, now: 1800000000, push() {}, pushBefore() {} }, [
                modelCommand('give', [5, 500004, 1]),
            ])
        })
        assert.equal(count(f, 500004), 1)
        assert.equal(f.state().petHandbookReportPending.length, 1)
        f.store.close()
        f = petModelFixture(name, file)
        assert.equal(count(f, 500001), 5)
        assert.equal(count(f, 500004), 1)
        const paidBeforeLoading = xp(f),
            loaded = f.call('MultiCampaignPlayerLoaded')
        assert.deepEqual(
            reports(f, loaded).map((r) => r.pet_id),
            [500004],
        )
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
        assert.equal(reports(f, f.call('MultiCampaignPlayerLoaded'))[0].pet_id, 500007)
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
    } finally {
        f.store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('current real capture counts once and publishes its report before pet sync and catch callback', () => {
    const f = petModelFixture('handbook-report-capture'),
        target = '216172782119884241',
        cardId = 1000002
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.call('MultiCampaignPlayerLoaded')
        f.call('GMCommand', modelCommand('give', [3, cardId, 1]))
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
            request = { tar_id: target, item_id: cardId, catch_key: reservation.catch_key },
            caught = f.call('CatchPet', request),
            report = reports(f, caught)[0]
        assert(report)
        assert.equal(count(f, report.pet_id), 1)
        assert.equal(report.pet_guid, f.state().petCaptureResults[target].guid)
        assert(caught.findIndex((p) => p.id === 11023) < caught.findIndex((p) => p.id === 6517))
        assert.equal(reports(f, f.call('CatchPet', request)).length, 0)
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
        assert(!f.call('ProductFinish', request).some((p) => p.id === 11023))
        assert.equal(count(f, report.pet_id), 1)
    } finally {
        f.close()
    }
})
