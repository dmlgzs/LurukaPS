import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { nextOrnamentLevel } from '../src/ornament-upgrade.js'
import { ornamentProgressValue } from '../src/ornament-progress.js'
import { journeyModel } from '../src/journey.js'

test('current6021 records a real strengthening success and updates owned-level and complete-worn-set goals atomically', () => {
    const f = achievementFixture('journey-equipment-current'),
        { tables } = f,
        encode = f.protocol.encode,
        targets = () => f.state().journey.targets,
        raw = (tokens, state = f.state()) => ornamentProgressValue(tables, state, tokens)
    let hero, items, target
    try {
        assert(journeyModel(tables).byTarget.get(1520403).supported)
        const bySlot = new Map()
        for (const custom of tables.get('accessory_customed')) {
            const config = tables.find('accessory', custom.accessoryId)
            if (config?.rarity === 4 && config.type >= 1 && config.type <= 5 && !bySlot.has(config.type))
                bySlot.set(config.type, custom.id)
        }
        assert.equal(bySlot.size, 5)
        f.store.transact(f.session.id, 0, (state) => {
            state.tasks = []
            state.taskRecords = tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
            const rewards = grantRewards(
                tables,
                state,
                [
                    { itemtype: 1, itemid: 101010, itemnum: 1 },
                    ...[...bySlot]
                        .sort((a, b) => a[0] - b[0])
                        .map(([, itemid]) => ({ itemtype: 33, itemid, itemnum: 1 })),
                ],
                0,
                { randomInt: () => 0 },
            )
            hero = rewards.find((row) => row.itemtype === 1).guid
            items = rewards.filter((row) => row.itemtype === 15).map((row) => Number(row.guid))
            // Trusted old-level checkpoint, not five sets of played upgrades.
            for (const [index, guid] of items.entries())
                state.ornaments.find((row) => row.guid === guid).lv = index < 4 ? 6 : 5
            target = items[4]
        })
        const gearPackets = []
        for (const ornament_guid of items.slice(0, 4))
            gearPackets.push(...f.call('MoveOrnament', { hero_id: hero, ornament_guid }))
        assert.equal(raw([12275, 2, 5, 1]), 0, 'owned gold inventory is not five actually worn parts')
        const lastWear = f.call('MoveOrnament', { hero_id: hero, ornament_guid: items[4] })
        gearPackets.push(...lastWear)
        const wearSyncId = f.protocol.byName.get('SCProtoJourneySync').id,
            wearSync = f.protocol.decode('SCJourneySync', lastWear.find((packet) => packet.id === wearSyncId).payload)
        for (const [id, rarity] of [
            [4050402, 2],
            [4050403, 3],
            [4050404, 4],
        ]) {
            assert(journeyModel(tables).byTarget.get(id).supported)
            assert.equal(raw([12275, rarity, 5, 1]), 1, 'gold meets lower rarity floors, independent of quality1')
            assert.equal(wearSync.journey_target.find((row) => row.target_id === id).target_reward_status, 1)
        }
        assert(
            lastWear.findIndex((packet) => packet.id === wearSyncId) <
                lastWear.findIndex((packet) => packet.id === f.protocol.byName.get('CSProtoMoveOrnament').id),
        )
        assert.equal(raw([12212, 0, 1]), 0, 'pre-upgraded inventory is not an event receipt')
        assert.equal(raw([13005, 4, 6, 1]), 4)
        assert.equal(raw([13036, 6, 5, 1]), 0)
        assert.equal(targets()[4050401].complete, true, 'five actually worn parts complete the base wearing goal')
        assert.equal(targets()[4050408].complete, false)
        const achievement = f.protocol.byName.get('CSProtoAchievementSync'),
            gold = gearPackets
                .filter((packet) => packet.id === achievement.id)
                .flatMap((packet) => f.protocol.decode(achievement.rsp, packet.payload).achievements)
                .find((row) => row.id === 4010019)
        assert.equal(gold.count[0], 1, 'rarity4 is independent of the rolled quality1')
        assert(BigInt(gold.finish_time) > 0n)
        assert.equal(f.state().ornaments.find((row) => row.guid === target).quality, 1)
        const plan = nextOrnamentLevel(
            tables,
            f.state().ornaments.find((row) => row.guid === target),
        )
        f.store.transact(f.session.id, 0, (state) => grantRewards(tables, state, plan.costs))
        const before = f.state(),
            responseType = f.protocol.byName.get('CSProtoUpgradeOrnament').rsp
        f.protocol.encode = function (name, value) {
            if (name === responseType) throw Error('equipment-progress encode rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('UpgradeOrnament', { u32: target }), /equipment-progress encode rollback/)
        f.protocol.encode = encode
        assert.deepEqual(f.state().ornaments, before.ornaments)
        assert.deepEqual(f.state().ornamentEnhanceProgress, before.ornamentEnhanceProgress)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.equal(f.state().player.basic_info.gold, before.player.basic_info.gold)
        const packets = f.call('UpgradeOrnament', { u32: target }),
            syncId = f.protocol.byName.get('SCProtoJourneySync').id,
            synced = f.protocol.decode(
                'SCJourneySync',
                packets.find((packet) => packet.id === syncId).payload,
            ).journey_target
        assert.equal(raw([12212, 0, 1]), 1)
        assert.equal(raw([13005, 4, 6, 1]), 5)
        assert.equal(raw([13036, 6, 5, 1]), 1)
        for (const id of [1520403, 4050408])
            assert.equal(synced.find((row) => row.target_id === id).target_reward_status, 1)
        assert(packets.findIndex((packet) => packet.id === syncId) < packets.findIndex((packet) => packet.id === 6021))
        const broken = structuredClone(f.state())
        broken.ornaments.find((row) => row.guid === items[0]).wear_hero = '0'
        assert.equal(raw([13036, 6, 5, 1], broken), 0, 'a one-sided stale binding is not a full worn set')
        assert.equal(raw([12275, 4, 5, 1], broken), 0)
        const trial = structuredClone(f.state())
        trial.ornaments.find((row) => row.guid === items[0]).trial = true
        assert.equal(raw([12275, 4, 5, 1], trial), 0, 'trial equipment does not complete a permanent set')
        assert.equal(raw([13005, 4, 6, 1], trial), 4, 'the shared owned-level source also excludes trial items')
        f.call('RemoveOrnament', { hero_id: hero, type: 1 })
        assert.equal(raw([13036, 6, 5, 1]), 0)
        assert.equal(raw([12275, 4, 5, 1]), 0)
        assert.equal(targets()[4050408].complete, true)
        assert.equal(targets()[4050404].complete, true)
        f.store.flushPending()
        const persisted = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.equal(persisted.ornamentEnhanceProgress.count, 1)
        assert.equal(persisted.journey.targets[4050408].complete, true)
        assert.equal(persisted.journey.targets[4050404].complete, true)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
