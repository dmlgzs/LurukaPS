import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { farmHarvestFixture } from './farm-harvest-current-fixture.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { grantRewards } from '../src/rewards.js'
import { farmHarvestProgressRule, farmHarvestProgressValue } from '../src/farm-harvest-progress.js'

test('golden crops count real manual rewards and worker storage claims by units with atomic threshold and cold persistence', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-golden-crops-')), 'private.sqlite'),
        name = 'golden-crop-achievements-current'
    let f = farmHarvestFixture(name, file)
    try {
        const goals = ['15090#1', '15090#10'].map((condition) =>
                f.tables.get('achievement').find((r) => r.finishCondition === condition),
            ),
            entry = (goal) => achievementLedger(f.state()).entries[goal.id],
            value = (goal) => entry(goal)?.value ?? 0,
            drop = f.tables.find('home_drop', Number(f.tables.find('home_seeds', 1).harvestSurprise)),
            itemId = Number(drop.itemId),
            decode = (packets, name) => {
                const e = f.protocol.byName.get('CSProto' + name)
                return f.protocol.decode(e.rsp, packets.find((p) => p.id === e.id).payload)
            },
            growGolden = () => {
                let draws = 0
                // Normal branch, successful actual surprise roll, then high
                // draws so optional extra yields do not change the boundary.
                const rng = (maximum) => (++draws === 2 ? 0 : maximum - 1)
                f.grow(1, 100, { harvestRng: rng })
            }
        assert(goals.every(Boolean))
        assert.equal(drop.isSurprise, 1)
        assert.equal(drop.minValue, 4)
        assert.equal(drop.maxValue, 4)
        f.edit((s) => grantRewards(f.tables, s, [{ itemtype: 3, itemid: itemId, itemnum: 99 }]))
        f.call('GetRechargePopupData')
        assert(
            goals.every((goal) => value(goal) === 0),
            'old inventory is not a harvest receipt',
        )
        const initialPoints = achievementPoints(f.tables, f.state())
        growGolden()
        const firstPackets = f.harvest(),
            first = decode(firstPackets, 'FieldHarvest')
        assert(first.reward.rewards.some((r) => r.itemid === itemId && r.itemnum === 4))
        assert.equal(value(goals[0]), 1)
        assert(entry(goals[0]).finishTime > 0)
        assert.equal(value(goals[1]), 4, 'four actual products, not one click')
        f.assign()
        growGolden()
        const stored = decode(f.harvest(100, true), 'FieldHarvest')
        assert.deepEqual(stored.reward.rewards, [])
        assert.equal(value(goals[1]), 4, 'worker deposit is not credited until the successful claim')
        const reward = decode(f.call('GetAutoWorkCropReward', { u32: 20 }), 'GetAutoWorkCropReward')
        assert(reward.reward.rewards.some((r) => r.itemid === itemId && r.itemnum === 4))
        assert.equal(value(goals[1]), 8)
        const once = structuredClone(f.state().home.farmHarvestProgress)
        f.call('GetAutoWorkCropReward', { u32: 20 })
        assert.deepEqual(f.state().home.farmHarvestProgress, once)
        assert.equal(value(goals[1]), 8)
        growGolden()
        const before = f.state(),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            disk = sql(),
            encode = f.protocol.encode,
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('golden-crop-achievement-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.harvest(), /golden-crop-achievement-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.harvest(),
            sync = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id),
            ack = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoFieldHarvest').id)
        assert.equal(value(goals[1]), 10)
        assert(entry(goals[1]).finishTime > 0)
        assert(sync >= 0 && sync < ack)
        assert(f.protocol.decode(schema, packets[sync].payload).achievements.some((r) => r.id === goals[1].id))
        assert(achievementPoints(f.tables, f.state()) >= initialPoints + goals.reduce((n, r) => n + r.achPoint, 0))
        const ordinary = structuredClone(f.state()),
            normalDrop = f.tables.find('home_drop', Number(f.tables.find('home_seeds', 1).homeDropId)),
            manual = Object.keys(ordinary.home.farmHarvestProgress.counts)
                .find((key) => key.startsWith('manual:'))
                .split(':')
        manual[3] = normalDrop.itemType
        manual[4] = normalDrop.itemId
        ordinary.home.farmHarvestProgress.counts = { [manual.join(':')]: 100 }
        assert.equal(
            farmHarvestProgressValue(f.tables, ordinary, [15090, 10]),
            0,
            'ordinary products remain excluded even at high quantity',
        )
        const ambiguous = {
            get: (name) =>
                name === 'home_seeds'
                    ? f.tables
                          .get(name)
                          .map((row) => (row.id === 1 ? { ...row, homeDropId: row.harvestSurprise } : row))
                    : f.tables.get(name),
            find: (name, id) => ambiguous.get(name).find((row) => row.id === id),
        }
        assert(
            !farmHarvestProgressRule(ambiguous, [15090, 10]),
            'the same product cannot prove its golden branch after roles become ambiguous',
        )
        assert(
            farmHarvestProgressRule(ambiguous, [12062, 3, itemId, 1]),
            'the existing ordinary harvest model remains available',
        )
        for (const goal of goals) {
            f.call('AchievementReward', { u32: goal.id })
            f.call('AchievementReward', { u32: goal.id })
        }
        const completed = goals.map((r) => structuredClone(entry(r))),
            history = structuredClone(f.state().home.farmHarvestProgress)
        f.close()
        f = farmHarvestFixture(name, file, { resume: true })
        assert.deepEqual(
            goals.map((r) => entry(r)),
            completed,
        )
        assert.deepEqual(f.state().home.farmHarvestProgress, history)
    } finally {
        f.close()
    }
})
