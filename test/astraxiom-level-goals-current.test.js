import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { addItems } from '../src/inventory.js'
import { journeyModel } from '../src/journey.js'
import { journeyAstraxiomLevelRule, journeyAstraxiomLevelValue } from '../src/journey-astraxiom-level.js'

test('current9149 advances the regional collection level goals, publishes before callback and preserves rollback/relogin/claim receipts', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base)
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-astraxiom-goals-')),
        file = path.join(directory, 'state.sqlite')
    let store,
        game,
        session = {},
        sequence = 1
    const build = () => {
        store = new Store(file)
        game = new Game(protocol, store, tables, {
            clock: () => 1800000000,
            productionWorkPolicy: cfg.productionWorkPolicy,
        })
    }
    const call = (name, data = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: sequence++, payload: protocol.encode(e.req, data) })
    }
    const state = () => store.load(session.id).state
    const disk = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    const goal = () => state().journey.targets[3070316]
    const count = (id) =>
        state()
            .player.sbag_infos.items.filter((r) => r.itemid === id)
            .reduce((sum, r) => sum + r.itemnum, 0)
    const level = () => journeyAstraxiomLevelValue(tables, state(), [16042, 100, 3])
    const decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
    try {
        build()
        call('EnterGame', { open_id: 'private-astraxiom-level-goals' })
        const model = journeyModel(tables)
        assert.deepEqual(
            [3070316, 3070317].map((id) => model.byTarget.get(id).supported),
            [true, true],
        )
        assert.equal(
            journeyAstraxiomLevelRule(tables, [16042, 1, 3]),
            false,
            'region selector is not the altar table primary key',
        )
        assert.equal(level(), 0)
        assert.deepEqual(goal(), { value: 0, complete: false, claimed: false })
        const stages = tables
            .get('explore_oculus')
            .filter((r) => r.regionid === 100)
            .sort((a, b) => a.lv - b.lv)
        assert.equal(journeyAstraxiomLevelRule(tables, [16042, 100, stages.length + 1]), false)
        const total = stages.slice(0, 3).reduce((sum, r) => sum + r.oculusnum, 0)
        store.transact(session.id, 0, (s) => {
            // Trusted completed intro Journey checkpoint, not a replay of it.
            s.journey.tasks[20000] = { complete: true, claimed: true }
            addItems(s, [{ itemid: 100013, itemnum: total }])
        })
        assert.equal(level(), 0, 'owned/picked-up material does not raise the submitted regional level')
        // Official 20261215214826: 4 submitted, 1 completed, 1/3 on Journey.
        const first = call('OculusSubmit', { area_id: 100, count: 4 })
        assert.equal(level(), 1)
        assert.deepEqual(state().astraxiom.regions[100], { submitted_count: 4, claimed_stage: 1 })
        assert.equal(goal().value, 1)
        assert.equal(goal().complete, false)
        assert.equal(
            decode(first.find((p) => p.id === 11880)).journey_target.find((r) => r.target_id === 3070316)
                .target_progress[0].condition_val,
            1,
        )
        assert.equal(state().journey.targets[3070317].value, 0, 'other region keeps its own current level')
        call('OculusSubmit', { area_id: 100, count: 2 })
        assert.equal(level(), 2)
        assert.deepEqual(goal(), { value: 2, complete: false, claimed: false })
        const remaining = total - 6
        const before = state(),
            beforeDisk = disk(),
            cache = session.syncCache,
            cacheImage = structuredClone(cache),
            packet = game.packet
        try {
            game.packet = function (name, data, ...args) {
                if (name === 'SCProtoJourneySync') throw Error('astraxiom-level-publication')
                return packet.call(this, name, data, ...args)
            }
            assert.throws(() => call('OculusSubmit', { area_id: 100, count: remaining }), /astraxiom-level-publication/)
        } finally {
            game.packet = packet
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeDisk)
        assert.strictEqual(session.syncCache, cache)
        assert.deepEqual(session.syncCache, cacheImage)
        const completed = call('OculusSubmit', { area_id: 100, count: remaining })
        const inventory = completed.findIndex((p) => p.id === protocol.byName.get('CSProtoSyncPlayerData').id)
        const sync = completed.findIndex((p) => p.id === protocol.byName.get('SCProtoJourneySync').id)
        const response = completed.findIndex((p) => p.id === protocol.byName.get('CSProtoOculusSubmit').id)
        assert(
            inventory >= 0 && sync > inventory && response > sync,
            'inventory and goal must be ready before the submit response callback',
        )
        assert.deepEqual(decode(completed[response]).area, { area_id: 100, submitted_count: total, claimed_stage: 3 })
        assert.equal(level(), 3, 'the third completed stage satisfies the journey goal')
        assert.deepEqual(goal(), { value: 3, complete: true, claimed: false })
        assert.equal(
            decode(completed[sync]).journey_target.find((r) => r.target_id === 3070316).target_reward_status,
            1,
        )
        assert.equal(count(100013), 0)
        assert.equal(state().journey.targets[3070317].complete, false)
        const gold = state().player.basic_info.gold,
            item = count(1000004)
        call('JourneyTaskFinish', { u32s: [70316] })
        assert.equal(goal().claimed, true)
        assert.equal(state().player.basic_info.gold, gold + 1000)
        assert.equal(count(1000004), item + 2)
        const claimed = state().player.basic_info.gold,
            claimedItems = count(1000004)
        call('JourneyTaskFinish', { u32s: [70316] })
        assert.equal(state().player.basic_info.gold, claimed)
        assert.equal(count(1000004), claimedItems)
        store.close()
        store = null
        session = {}
        build()
        const reloaded = call('EnterGame', { open_id: 'private-astraxiom-level-goals' })
        const area = decode(reloaded.find((p) => p.id === protocol.byName.get('SCProtoOculusSync').id)).areas.find(
            (a) => a.area_id === 100,
        )
        assert.deepEqual(area, { area_id: 100, submitted_count: total, claimed_stage: 3 })
        assert.equal(level(), 3)
        assert.deepEqual(goal(), { value: 3, complete: true, claimed: true })
        assert.equal(state().player.basic_info.gold, claimed)
        assert.equal(count(1000004), claimedItems)
    } finally {
        store?.close()
        fs.rmSync(file, { force: true })
        fs.rmdirSync(directory)
    }
})
