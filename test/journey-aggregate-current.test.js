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
import { savedRow } from './helpers/committed-player.js'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import productionWorkPolicy from '../configs/production-work-policy.json' with { type: 'json' }

test('6554 reconciles the workbenches as one batch and leaves unselected output for a separate claim', () => {
    const f = productionWorkGameFixture('aggregate-workbenches', { productionWorkPolicy, layoutVersion: 5 })
    try {
        f.call('PetStationInHomeHub', { type: 1, pet_guid: f.workerGuid })
        const ids = [1, 992952, 992953, 992954]
        f.edit((s) => {
            for (const guid of ids.slice(1))
                s.home.builds.push({
                    guid,
                    build_id: 20231,
                    build_type: 2,
                    status: 1,
                    locate: { block_id: 101, anchor: 7536750 + (guid - 992952) * 2000, direction: 0 },
                })
        })
        for (const build_guid of ids) f.call('ProductStart', { build_guid, product_id: 302001, count: 1 })
        f.advance(100)
        const before = f.bag(350000)
        const review = f.game.reviewProduction
        let reconciliations = 0
        f.game.reviewProduction = function (s, t, phase, ...args) {
            if (phase === 'reconcile') reconciliations++
            return review.call(this, s, t, phase, ...args)
        }
        const claim = (build_guid) => f.call('GetAllBuildReward', { build_guid })
        const selected = ids.slice(0, 3)
        const packets = claim(selected)
        const result = f.protocol.decode(f.protocol.byId.get(6554).rsp, packets.find((p) => p.id === 6554).payload)
        assert.equal(result.base.length, 1)
        assert.equal(result.base[0].award.rewards.find((r) => r.itemid === 350000).itemnum, 3)
        assert.equal(result.base[0].award.rewards.find((r) => r.itemid === 350000).display_items[0].itemnum, 3)
        assert.equal(f.bag(350000), before + 3)
        assert.equal(f.state().home.craftCounts[302001], 3)
        assert.equal(homeAggregateClaimCount(f.state()), 1)
        // One batch refresh plus the outer transaction's household check.
        assert(reconciliations <= 2)
        assert.equal(f.state().home.productionJobs[ids[3]].length, 1)
        claim(selected)
        assert.equal(homeAggregateClaimCount(f.state()), 1)
        assert.equal(f.bag(350000), before + 3)
        f.call('ProductFinish', { guid: ids[3], is_all: true })
        assert.equal(f.bag(350000), before + 4)
        assert.equal(f.state().home.craftCounts[302001], 4)
    } finally {
        f.close()
    }
})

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
                tables,
                state,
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
        // Remote management is now allowed out of combat. Verify the active
        // battle rejection without consuming the stock needed for 6554.
        const enemy = ((3n << 56n) | 12346n).toString()
        f.call('ObjHatredIncSync', {
            inc: true,
            info: { id: enemy, target_obj_ids: [], player_obj_ids: [f.session.id] },
        })
        const inBattle = structuredClone(f.state())
        assert.throws(() => f.call('GetAutoWorkCropReward', { u32: farm.guid }), { code: ErrorCode.PlayerInFight })
        assert.deepEqual(f.state(), inBattle)
        f.call('HatredResetToHomeSync', { obj_id: enemy })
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
        const gear = response.base.find((row) => row.type === 8).award.rewards
        assert.equal(new Set(gear.map((r) => r.guid)).size, 2)
        for (const r of gear) {
            assert.equal(r.itemtype, 15)
            assert.equal(r.display_items.length, 1)
            assert.equal(r.display_items[0].itemid, r.itemid)
            assert(!r.display_items[0].guid || r.display_items[0].guid === '0')
            assert.equal(f.state().ornaments.find((o) => String(o.guid) === r.guid).id, r.itemid)
        }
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
        const saved = JSON.parse(savedRow(f.store, f.session.id).state)
        assert.equal(saved.homeAggregateClaimProgress.count, 10)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
