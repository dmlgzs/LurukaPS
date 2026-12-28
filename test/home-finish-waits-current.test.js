import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { giveProductionWorker } from './production-work-game-fixture.js'

const config = configuration(),
    tables = new Tables(config.tables),
    protocol = new Protocol(config.base),
    text = (value) => Buffer.from(String(value)).toString('base64'),
    start = 1800000000
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-finish-waits-'))
test.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5 }))

function fixture(name, policies) {
    const file = path.join(directory, name + '.sqlite')
    let now = start,
        seq = 1,
        store,
        game,
        session
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
            })
            .map(decode)
    }
    const decode = ({ id, payload }) => ({ id, data: protocol.decode(protocol.byId.get(id).rsp, payload) })
    const open = () => {
        store = new Store(file)
        session = {}
        game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0, ...policies })
        call('EnterGame', { open_id: name })
    }
    open()
    return {
        call,
        state: () => store.load(session.id).state,
        edit: (change) => store.transact(session.id, 0, change),
        finish(...args) {
            const packets = call('GMCommand', { command: text('finishwait'), args: args.map(text) })
            const reply = packets.find((packet) => packet.id === protocol.byName.get('CSProtoGMCommandsSync').id)
            const home = packets.filter((packet) => packet.id === protocol.byName.get('CSProtoHomeSync').id)
            return {
                message: Buffer.from(reply.data.result, 'base64').toString(),
                builds: home.flatMap((packet) => packet.data.home_builds ?? []),
            }
        },
        advance(seconds) {
            now += seconds
            return game.tick(session.id, session).map(decode)
        },
        now: () => now,
        restart() {
            store.close()
            open()
        },
        close: () => store.close(),
    }
}
function prepareHome(f) {
    let eggs, worker
    f.edit((state) => {
        state.world.map_id = Number(tables.get('game').find((row) => row.title === 'HOME_ID').value)
        state.tasks = []
        state.taskRecords = tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
        state.player.basic_info.lv = 40
        state.home.level = 10
        const granted = grantRewards(
            tables,
            state,
            [
                { itemtype: 13, itemid: 30231, itemnum: 1 },
                { itemtype: 14, itemid: 20004001, itemnum: 2 },
                { itemtype: 3, itemid: 300000, itemnum: 1000 },
                { itemtype: 3, itemid: 1000001, itemnum: 5 },
                { itemtype: 3, itemid: 312001, itemnum: 50 },
            ],
            0,
            { randomInt: () => 0 },
        )
        eggs = granted.filter((row) => row.itemtype === 14).map((row) => Number(row.guid))
        worker = giveProductionWorker(tables, state, state.home.builds.find((row) => row.guid === 1).build_id).guid
    })
    f.call('BuildLocate', { build_id: 30231, locate: { block_id: 101, anchor: gridAnchor(-50, -25), direction: 0 } })
    const hatchery = f.state().home.builds.find((row) => row.build_type === 12).guid
    return { eggs, worker, hatchery }
}

for (const [name, policies] of [
    [
        'managed',
        { productionWorkPolicy: config.productionWorkPolicy, homeAutomationPolicy: config.homeAutomationPolicy },
    ],
    ['plain', {}],
])
    test(`finishwait completes eggs, queues and quick production at once and they stay claimable (${name})`, () => {
        const f = fixture('finish-waits-' + name, policies)
        try {
            const { eggs, worker, hatchery } = prepareHome(f)
            f.call('PetStationed', { pet_guid: worker, build_guid: 1, build_type: 1 })
            f.call('ProductStart', { build_guid: 1, product_id: 302001, count: 5 })
            f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
            for (const egg_guid of eggs) {
                f.call('SetEggCatchCard', { egg_guid, catch_card_id: 1000001 })
                f.call('HatchPetEgg', { build_guid: hatchery, egg_guid })
            }
            f.call('SimpleProductStart', { product_id: 501001, count: 5, select_material: [] })
            f.advance(1)
            const satiety = () => f.state().pets.find((pet) => pet.guid === worker).satiety_val,
                fed = satiety(),
                cards = () =>
                    f
                        .state()
                        .player.sbag_infos.items.filter((row) => row.itemid === 1000001)
                        .reduce((sum, row) => sum + row.itemnum, 0),
                held = cards()
            const queue = (guid) => f.state().home.builds.find((row) => row.guid === guid).product
            assert(queue(1).some((row) => row.total_count > 0))

            const hatched = f.finish('hatch')
            assert.match(hatched.message, /孵化 2 项/)
            assert(queue(1)[0].total_count > 0, 'the workbench keeps its own wait')
            assert.deepEqual(
                hatched.builds.find((row) => row.guid === hatchery).hatch.hatch_infos.map((row) => row.state),
                [3, 3],
                'queued eggs are ready as well',
            )
            const made = f.finish('production')
            assert.match(made.message, /生产 2 项/)
            const bench = made.builds.find((row) => row.guid === 1)
            assert.equal(bench.product[0].finish_count, 5)
            assert(bench.product[0].total_finish_time <= f.now())
            assert.equal(satiety(), fed, 'skipped work costs the worker nothing')
            assert.match(f.finish().message, /没有正在等待的项目/)

            f.advance(1)
            assert.equal(f.state().simpleProducts.length, 0)
            assert(cards() > held, 'quick production paid by itself')
            f.restart()
            const pets = f.state().pets.length
            const { data } = f
                .call('ProductFinish', {
                    guid: hatchery,
                    product_guids: queue(hatchery).map((row) => row.product_guid),
                })
                .find((packet) => packet.id === 6111)
            assert.equal(data.reward.rewards.filter((row) => row.itemtype === 5).length, 2)
            assert.equal(f.state().pets.length, pets + 2)
            f.call('ProductFinish', { guid: 1, product_guids: queue(1).map((row) => row.product_guid) })
            assert.equal(queue(1).length, 0)
            // The next batch starts its own full wait.
            f.call('ProductStart', { build_guid: 1, product_id: 302001, count: 1 })
            assert.equal(queue(1)[0].finish_count ?? 0, 0)
            assert(queue(1)[0].finish_time > f.now())
        } finally {
            f.close()
        }
    })

test('finishwait ripens watered crops and trees with their sealed harvest and leaves dry ones', () => {
    const f = fixture('finish-waits-farm', {
        productionWorkPolicy: config.productionWorkPolicy,
        homeAutomationPolicy: config.homeAutomationPolicy,
    })
    try {
        prepareHome(f)
        const type = tables.find('home_fieldtype', 3),
            group = tables
                .get('home_building_group')
                .find((row) => row.groupId === tables.find('home_building', type.homeBuildingId).groupId)
        f.edit((state) => {
            // Two single fields for ordinary crops, one for a tree and four for a large tree.
            for (let i = 0; i < 8; i++)
                state.home.builds.push({
                    guid: 100 + i,
                    build_id: type.homeBuildingId,
                    build_type: group.type,
                    status: 1,
                    locate: {
                        block_id: 102,
                        anchor: gridAnchor(-50 + (i % 2) * 2 + Math.floor(i / 4) * 6, 10 + (Math.floor(i / 2) % 2) * 2),
                        direction: 0,
                    },
                    crop_info: { field_type: 3, water_num: type.waterMax, water_max: type.waterMax },
                })
            grantRewards(
                tables,
                state,
                [310001, 310975, 310970].map((itemid) => ({ itemtype: 3, itemid, itemnum: 3 })),
            )
        })
        const plant = (build_guid, seed_id, follower_build_guids = []) =>
            f.call('FieldPlant', { plant_info: [{ build_guid, seed_id, follower_build_guids }] })
        plant(100, 310970, [101, 102, 103])
        plant(104, 310001)
        plant(105, 310975)
        plant(106, 310001)
        for (const build_guid of [100, 104, 105]) f.call('FieldWater', { build_guid })
        f.advance(60)
        const field = (guid) => f.state().home.builds.find((row) => row.guid === guid),
            sealed = structuredClone([104, 105].map((guid) => field(guid).crop_info.drop_result.reward.rewards))
        assert.throws(() => f.call('FieldHarvest', { build_guid: 104 }), /not ready/)

        const { message, builds } = f.finish('farm')
        assert.match(message, /种植 3 项/)
        assert.match(message, /1 株作物还没浇水/)
        for (const guid of [100, 104, 105]) {
            const crop = builds.find((row) => row.guid === guid).crop_info
            // HomeBuildCropData.GetState: a finish time that has passed means ripe.
            const ready = crop.state === 2 ? crop.state_finish_time + crop.pre_cost_time : crop.state_finish_time
            assert(ready > 0 && ready <= f.now(), String(guid))
        }
        assert.equal(field(106).crop_info.state, 1)
        f.restart()
        const harvest = (build_guid) =>
            f.call('FieldHarvest', { build_guid }).find((packet) => packet.data?.reward && packet.data.build_guid)?.data
        const rows = (reward) => reward.rewards.map(({ itemid, itemnum }) => [itemid, itemnum])
        const fruit = field(100).crop_info.dna_fruit_drop_result.reward
        assert.deepEqual(rows(harvest(104).reward), rows({ rewards: sealed[0] }))
        // A tree may add the surprise it reserved for this round.
        assert.deepEqual(rows(harvest(105).reward).slice(0, sealed[1].length), rows({ rewards: sealed[1] }))
        assert.deepEqual(rows(harvest(100).reward), rows(fruit))
        // Trees go on with a full next round, which can be finished again.
        assert(f.state().home.dnaTrees.roots[100].ready > f.now())
        assert(field(105).crop_info.state_finish_time > f.now())
        assert.match(f.finish('farm').message, /种植 2 项/)
        f.advance(1)
        harvest(100)
        harvest(105)
    } finally {
        f.close()
    }
})
