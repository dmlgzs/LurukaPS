import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { ensureHomeFarmHouses } from '../src/home.js'
import { planCropHarvest } from '../src/crop-rewards.js'
import { storeFarmHarvest } from '../src/farm-storage.js'
import { homeAggregateClaimCount } from '../src/home-aggregate-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('current remote6554 claims farm and production in one transaction and credits one nonempty batch', () => {
    const f = achievementFixture('journey-aggregate-current'),
        { tables } = f,
        encode = f.protocol.encode,
        recipe = tables.find('accessory_product', 1)
    let now = 1800000000
    f.game.clock = () => now
    f.game.rng = () => 0
    try {
        assert.equal(homeAggregateClaimCount(f.state()), 0)
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted qualification only; no material dungeon or full guide run.
            state.player.basic_info.lv = 45
            state.tasks = []
            state.taskRecords = tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
            const [, material] = recipe.unlockCondition.split('#').map(Number)
            state.materialDungeonRecords = {
                [material]: {
                    material_id: material,
                    difficulty_id: tables.find('dungeon_material', material).diff,
                    material_star: 0,
                    success_count: 1,
                    success_time: String(now),
                },
            }
            grantRewards(tables, state, [
                { itemtype: 13, itemid: 20241, itemnum: 1 },
                { itemtype: 13, itemid: 20171, itemnum: 1 },
                { itemtype: 10, itemid: 2, itemnum: 1000000 },
                ...parseRewards(recipe.material).map((row) => ({ ...row, itemnum: row.itemnum * 4 })),
            ])
        })
        for (const [build_id, x] of [
            [20241, -50],
            [20171, -35],
        ])
            f.call('BuildLocate', { build_id, locate: { block_id: 101, anchor: gridAnchor(x, -25), direction: 0 } })
        const station = f.state().home.builds.find((row) => row.build_id === 20241 && row.locate),
            farm = f.state().home.builds.find((row) => row.build_id === 20171 && row.locate)
        f.store.transact(f.session.id, 0, (state) => {
            ensureHomeFarmHouses(tables, state)
            // Qualified previously harvested stock from the current reward
            // planner, not a claim that this test played planting/harvesting.
            const harvest = planCropHarvest(tables, state, 1, 2, () => 0)
            assert(harvest.rewards.length > 0)
            storeFarmHarvest(
                state.home.builds.find((row) => row.guid === farm.guid),
                harvest.rewards,
            )
            state.homeAggregateClaimProgress = { version: 1, count: 9, revision: 1 }
            // Location checkpoint after placing buildings, without replaying travel.
            state.world.map_id = 100
        })
        f.call('ProductOrnamentStart', {
            build_guid: station.guid,
            product_id: recipe.id,
            count: 2,
            select_material: [],
        })
        now = Math.max(...f.state().home.productionJobs[station.guid].map((job) => job.start + job.seconds * job.count))
        assert.equal(f.state().world.map_id, 100)
        assert.throws(
            () => f.call('GetAutoWorkCropReward', { u32: farm.guid }),
            (error) => error.code === ErrorCode.InvalidArgument && /requires the home scene/.test(error.message),
        )
        const request = { build_guid: [station.guid, farm.guid] },
            before = f.state(),
            responseType = f.protocol.byName.get('CSProtoGetAllBuildReward').rsp
        f.protocol.encode = function (name, value) {
            if (name === responseType) throw Error('aggregate-journey encode rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('GetAllBuildReward', request), /aggregate-journey encode rollback/)
        f.protocol.encode = encode
        assert.deepEqual(f.state().home.productionJobs, before.home.productionJobs)
        assert.deepEqual(
            f.state().home.builds.find((row) => row.guid === farm.guid).auto_info.crops,
            before.home.builds.find((row) => row.guid === farm.guid).auto_info.crops,
        )
        assert.deepEqual(f.state().ornaments, before.ornaments)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.equal(homeAggregateClaimCount(f.state()), 9)
        assert.throws(
            () => f.call('GetAllBuildReward', { build_guid: [station.guid, farm.guid, 0xffffffff] }),
            (error) => error.code === ErrorCode.HomeNoBuild,
        )
        const packets = f.call('GetAllBuildReward', request),
            response = f.protocol.decode(responseType, packets.find((packet) => packet.id === 6554).payload),
            syncId = f.protocol.byName.get('SCProtoJourneySync').id,
            target = f.protocol
                .decode('SCJourneySync', packets.find((packet) => packet.id === syncId).payload)
                .journey_target.find((row) => row.target_id === 2030031)
        assert.deepEqual(
            response.base.map((row) => row.type).sort((a, b) => a - b),
            [8, 16],
        )
        assert.equal(response.base.find((row) => row.type === 8).award.rewards.length, 2)
        assert.equal(f.state().ornaments.length, (before.ornaments ?? []).length + 2)
        assert.equal(homeAggregateClaimCount(f.state()), 10, 'one multi-building click is one accepted batch')
        assert.equal(target.target_progress[0].condition_val, 10)
        assert.equal(target.target_reward_status, 1)
        assert(packets.findIndex((packet) => packet.id === syncId) < packets.findIndex((packet) => packet.id === 6554))
        assert.equal(f.state().world.map_id, 100, 'remote claiming does not move the player')
        const repeated = f.call('GetAllBuildReward', request)
        assert.deepEqual(
            f.protocol.decode(responseType, repeated.find((packet) => packet.id === 6554).payload).base,
            [],
        )
        assert.equal(homeAggregateClaimCount(f.state()), 10)
        f.store.flushPending()
        const saved = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.equal(saved.homeAggregateClaimProgress.count, 10)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
