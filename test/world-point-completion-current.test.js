import test from 'node:test'
import assert from 'node:assert/strict'
import { naturalPointFixture, pointSource } from './world-point-activation-current-fixture.js'
import { currentWorldPointCatalogue } from '../src/world-point-catalogue.js'
import {
    worldPointCompletionRule,
    worldPointCompletionValue,
    worldPointCompletionSignature,
} from '../src/world-point-completion-progress.js'
import { journeyModel, observeJourney } from '../src/journey.js'
import { achievementCatalogue, achievementSnapshot, achievementPoints } from '../src/achievements.js'

test('current last natural star and small point complete map goals atomically without confusing map flags, other maps or exploration grants', () => {
    const f = naturalPointFixture('map-completion'),
        { tables } = f,
        catalogue = currentWorldPointCatalogue(tables),
        by = (map, mark) => catalogue.bindings.filter((r) => r.mapId === map && r.markType === mark),
        raw = (kind, map, s = f.state(), facts) => worldPointCompletionValue(tables, s, [kind, map], facts),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        journey = (packets, id) =>
            packets.flatMap((p) => (p.id === 11880 ? decode(p).journey_target : [])).find((r) => r.target_id === id),
        achievement = (packets, id) =>
            packets.flatMap((p) => (p.id === 9900 ? decode(p).achievements : [])).find((r) => r.id === id)
    try {
        const jm = journeyModel(tables),
            am = achievementCatalogue(tables)
        assert([3070313, 3070314, 3070315].every((id) => jm.byTarget.get(id).supported))
        assert([3010001, 3010002].every((id) => am.rules.get(id).supported))
        assert.equal(worldPointCompletionRule(tables, [15029, 999999]), false)
        assert.equal(worldPointCompletionRule(tables, [15029, 100, 1]), false)
        assert.equal(worldPointCompletionRule(tables, [16038, 0]), false)
        const administrative = structuredClone(f.state())
        administrative.world.unlockAllMaps = true
        administrative.world.points = [10101, 620301, ...by(101, 2).map((r) => r.pointId)]
        assert.equal(raw(15029, 100, administrative), 0)
        assert.equal(raw(15029, 101, administrative), 1)
        administrative.world.points = by(101, 44)
            .filter((r) => r.locked)
            .map((r) => r.pointId)
        assert(!administrative.world.points.includes(101027))
        assert.equal(
            raw(16038, 101, administrative),
            1,
            'table-default unlocked nodes match sceneState without a saved unlock',
        )
        administrative.world.points.pop()
        assert.equal(raw(16038, 101, administrative), 0)
        const unearned = structuredClone(f.state())
        unearned.journey.targets[3070313] = { value: 1, complete: false, claimed: false }
        unearned.achievements.entries[3010001] = { value: 1, finishTime: 0, claimed: false }
        observeJourney(tables, unearned, [15029, 16038], 1800000000)
        const oldWire = achievementSnapshot(tables, unearned, 1800000000).achievements.find((r) => r.id === 3010001)
        assert.deepEqual(unearned.journey.targets[3070313], { value: 0, complete: false, claimed: false })
        assert.deepEqual(oldWire.count, [0])
        assert.equal(oldWire.finish_time, '0')
        const main = pointSource(tables),
            small = pointSource(tables, 201037),
            mainIds = by(100, 2).map((r) => r.pointId),
            smallIds = by(100, 44).map((r) => r.pointId)
        assert.equal(mainIds.length, 5)
        assert.equal(smallIds.length, 7)
        assert(!mainIds.includes(10101))
        // Minimal qualified checkpoint: four legitimate prior star unlocks;
        // the final point is still locked and has no interaction receipt.
        f.edit((s) => {
            s.world.points = [10001, ...mainIds.filter((id) => id !== main.row.expandId)]
        })
        assert.equal(raw(15029, 100), 0)
        const before = structuredClone(f.state()),
            beforeDisk = disk(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoAchievementSync') throw Error('point-completion-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => f.call('WorldObjInteract', main.request), /point-completion-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const result = f.call('WorldObjInteract', main.request),
            star = achievement(result, 3010001)
        assert.equal(journey(result, 3070313).target_reward_status, 1)
        assert.deepEqual(star.count, [1])
        assert(BigInt(star.finish_time) > 0n)
        assert.equal(journey(result, 3070314).target_reward_status, 0)
        assert.deepEqual(journey(result, 3070314).target_progress, [{ condition_id: 15029, condition_val: 0 }])
        assert.equal(f.state().journey.targets[3070314].complete, false)
        assert.equal(result.findIndex((p) => p.id === 9103) < result.findIndex((p) => p.id === 11880), true)
        assert(result.findIndex((p) => p.id === 11880) < result.findIndex((p) => p.id === 9133))
        assert(result.findIndex((p) => p.id === 9900) < result.findIndex((p) => p.id === 9133))
        assert.equal(
            f.state().exploration.map_info.find((r) => r.map_id === 100).exp,
            70,
            'pre-owned nodes are not natural exploration receipts',
        )
        const facts = new Map()
        assert.equal(raw(15029, 100, f.state(), facts), 1)
        assert.equal(raw(16038, 100, f.state(), facts), 0)
        const signature = worldPointCompletionSignature(tables, f.state())
        const same = structuredClone(f.state())
        same.world.points.reverse()
        same.world.points.push(10001, 620301)
        assert.equal(worldPointCompletionSignature(tables, same), signature)
        f.edit((s) => {
            s.world.points.push(...smallIds.filter((id) => id !== small.row.expandId))
        })
        f.move(small)
        const second = f.call('WorldObjInteract', small.request)
        assert.equal(journey(second, 3070315).target_reward_status, 1)
        assert.equal(raw(16038, 100), 1)
        assert.equal(f.state().exploration.map_info.find((r) => r.map_id === 100).exp, 85)
        assert.equal(journey(f.call('WorldObjInteract', small.request), 3070315), undefined)
        const points = achievementPoints(tables, f.state())
        f.call('AchievementReward', { u32: 3010001 })
        assert.equal(f.state().achievements.entries[3010001].claimed, true)
        f.call('AchievementReward', { u32: 3010001 })
        assert.equal(achievementPoints(tables, f.state()), points)
        const receipts = structuredClone(f.state().journey.targets),
            terminal = structuredClone(f.state().achievements.entries[3010001])
        const removed = structuredClone(f.state())
        removed.world.points = []
        observeJourney(tables, removed, [15029, 16038], 1800000001)
        achievementSnapshot(tables, removed, 1800000001)
        assert.deepEqual(removed.journey.targets[3070313], receipts[3070313])
        assert.deepEqual(removed.achievements.entries[3010001], terminal)
        assert.deepEqual(JSON.parse(disk().state).achievements.entries[3010001], terminal)
        f.login({})
        assert.deepEqual(f.state().journey.targets[3070313], receipts[3070313])
        assert.deepEqual(f.state().journey.targets[3070315], receipts[3070315])
        assert.deepEqual(f.state().achievements.entries[3010001], terminal)
    } finally {
        f.store.close()
    }
})
