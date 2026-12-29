import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { treePlantValue } from '../src/tree-plant-progress.js'
import { journeyModel } from '../src/journey.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'

test('actual DNA FieldPlant counts one root, rolls back cost/history/sync, retains removal history and groups a newly planted higher-grade seed', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {}
    const game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (name, data = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, data) })
            .map((p) => ({ id: p.id, data: protocol.decode(protocol.byId.get(p.id).rsp, p.payload) }))
    }
    const state = () => store.load(session.id).state,
        sql = () => savedRow(store, session.id)
    const bag = (s, id) => s.player.sbag_infos.items.filter((x) => x.itemid === id).reduce((n, x) => n + x.itemnum, 0)
    const next = tables.find('home_seeds', 83).nextLevelSeedId
    const nextItem = tables.get('common_item').find((x) => x.type === 310 && x.subType === 33 && x.subId === next).id
    const request = (item) => ({
        plant_info: [{ seed_id: item, build_guid: 100, follower_build_guids: [101, 102, 103] }],
    })
    try {
        call('EnterGame', { open_id: 'tree-plant-journey-current' })
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 701
            s.player.basic_info.lv = 30
            // The current uproot action needs system 156 (106010 node 191).
            ;(s.taskRecords ??= []).push({ task_id: 106010, count: 1, time: 1790000000 })
            game.systemUnlocks.prepare(s)
            // Trusted existing reclaimed farmland, not a chapter replay.
            for (let i = 0; i < 4; i++)
                s.home.builds.push({
                    guid: 100 + i,
                    build_id: 20331,
                    build_type: 15,
                    status: 1,
                    locate: {
                        block_id: 102,
                        anchor: gridAnchor(-50 + (i % 2) * 2, 10 + Math.floor(i / 2) * 2),
                        direction: 0,
                    },
                    crop_info: { field_type: 3, water_num: 360, water_max: 360 },
                })
            grantRewards(tables, s, [
                { itemtype: 3, itemid: 310970, itemnum: 1 },
                { itemtype: 3, itemid: nextItem, itemnum: 1 },
            ])
        })
        const model = journeyModel(tables),
            treeRows = model.targets.filter((r) => r.tokens[0] === 12058)
        assert.equal(treeRows.length, 6)
        assert(
            treeRows.every((r) => r.supported),
            'both still-gated type2 species compile without opening their lifecycle',
        )
        assert.equal(treePlantValue(tables, state(), [12058, 310970, 2]), 0, 'seed inventory is not planting history')
        assert.equal(
            treePlantValue(tables, { home: { builds: [{ crop_info: { seed_id: 83 } }] } }, [12058, 310970, 2]),
            0,
            'old current trees do not fabricate history',
        )
        const before = state(),
            oldSql = sql(),
            encode = protocol.encode
        let injected = false
        protocol.encode = function (name, data) {
            if (
                name === protocol.byName.get('SCProtoJourneySync').rsp &&
                data.journey_target?.some(
                    (t) => t.target_id === 2030106 && t.target_progress?.some((p) => p.condition_val === 1),
                )
            ) {
                injected = true
                throw Error('tree-plant-first-codec')
            }
            return encode.call(this, name, data)
        }
        try {
            assert.throws(() => call('FieldPlant', request(310970)), /tree-plant-first-codec/)
        } finally {
            protocol.encode = encode
        }
        assert(injected)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), oldSql)
        const packets = call('FieldPlant', request(310970)),
            planted = state()
        assert.equal(bag(planted, 310970), bag(before, 310970) - 1)
        assert.equal(planted.home.treePlantProgress.counts[310970].count, 1)
        assert.equal(planted.home.treePlantProgress.counts[310970].seed_id, 83)
        assert.equal(planted.home.builds.find((b) => b.guid === 100).crop_info.seed_id, 83)
        for (const guid of [101, 102, 103])
            assert.equal(planted.home.builds.find((b) => b.guid === guid).crop_info.seed_id, undefined)
        assert.equal(planted.journey.targets[2030106].complete, true)
        assert.equal(planted.journey.targets[2030107].value, 1)
        assert.equal(planted.journey.targets[2030107].complete, false)
        assert.equal(planted.journey.targets[2030108].value, 0)
        const sync = packets.findIndex(
            (p) =>
                p.id === protocol.byName.get('SCProtoJourneySync').id &&
                p.data.journey_target?.some(
                    (t) => t.target_id === 2030106 && t.target_progress?.some((v) => v.condition_val === 1),
                ),
        )
        assert(
            sync >= 0,
            'same planting response must contain the current goal update; packet IDs: ' +
                packets.map((p) => p.id).join(','),
        )
        const current = state()
        assert.throws(
            () => call('FieldPlant', request(310970)),
            (e) => e.code === ErrorCode.HomeFieldHasCrop,
        )
        assert.deepEqual(state(), current, 'occupied-field repeat has no new cost or planting count')
        const upgraded = structuredClone(state())
        upgraded.home.builds.find((b) => b.guid === 100).crop_info.seed_id = next
        assert.equal(
            treePlantValue(tables, upgraded, [12058, 310970, 2]),
            1,
            'in-place growth/upgrade is not another planting',
        )
        call('FieldUnplant', { u32: 100 })
        assert.equal(state().home.treePlantProgress.counts[310970].count, 1)
        assert.equal(state().journey.targets[2030106].complete, true)
        assert.equal(state().journey.targets[2030107].value, 1)
        const beforeNext = bag(state(), nextItem)
        call('FieldPlant', request(nextItem))
        const result = state()
        assert.equal(bag(result, nextItem), beforeNext - 1)
        assert.equal(result.home.treePlantProgress.counts[nextItem].seed_id, next)
        assert.equal(result.home.treePlantProgress.counts[nextItem].count, 1)
        assert.equal(result.journey.targets[2030107].value, 2)
        assert.equal(result.journey.targets[2030107].complete, true)
        assert.equal(
            result.home.builds.filter((b) => [100, 101, 102, 103].includes(b.guid) && b.crop_info?.seed_id).length,
            1,
            'one current tree can have two genuine planting successes',
        )
        const saved = JSON.parse(sql().state)
        assert.equal(saved.home.treePlantProgress.counts[310970].count, 1)
        assert.equal(saved.home.treePlantProgress.counts[nextItem].count, 1)
        assert.equal(saved.journey.targets[2030107].complete, true)
    } finally {
        store.close()
    }
})
