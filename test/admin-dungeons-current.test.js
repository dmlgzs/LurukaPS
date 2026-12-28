import test from 'node:test'
import assert from 'node:assert/strict'
import { crisisClearCount } from '../src/crisis-dungeons.js'
import { grantHomeExperience, homeLevelNeeds } from '../src/home-experience.js'
import { materialDungeonUnlocked } from '../src/material-dungeons.js'
import { weeklyDungeonUnlocked } from '../src/weekly-dungeons.js'
import { adminPanelFixture } from './helpers/admin-panel-fixture.js'

const setLevel = (level) => (state) => {
    state.player.basic_info.lv = level
}
const owned = (state) => [state.player.sbag_infos, state.player.basic_info.gold, state.player.basic_info.diamond]

test('every stage list can be cleared at once, opens what follows and survives storage and login', async (t) => {
    const f = await adminPanelFixture(t),
        { tables } = f.server.game,
        name = 'admin-dungeons-offline',
        id = f.create(name, setLevel(60)),
        before = structuredClone(owned(f.state(id)))
    const { items } = await f.list(id, 'dungeons')
    assert.deepEqual(
        items.map((row) => row.key),
        ['entrust', 'material', 'weekly', 'crisis'],
    )
    assert.equal(materialDungeonUnlocked('13112#10101#1', f.state(id)), false)
    for (const { key } of items) {
        const saved = await f.change(id, 'dungeons', key, { all: 3 })
        assert.equal(saved.status, 200, key + JSON.stringify(saved.data))
        const { values } = await f.item(id, 'dungeons', key)
        assert(
            Object.entries(values).every(([field, value]) => value === (field === 'all' ? -2 : 3)),
            key,
        )
    }
    const state = f.state(id)
    assert.equal(Object.keys(state.entrust.records).length, tables.get('dungeon_entrust').length)
    assert.equal(Object.keys(state.materialDungeonRecords).length, tables.get('dungeon_material').length)
    assert.equal(materialDungeonUnlocked('2004#15|13112#10101#1', state), true)
    assert.equal(weeklyDungeonUnlocked('2004#20|13117#101#1', state), true)
    assert(crisisClearCount(state) > 40)
    assert.deepEqual(owned(state), before, 'nothing is handed out')
    f.server.store.flushPending()
    const client = await f.join(name)
    await client.barrier()
    const camp = f.received(client, 'CSProtoMultiCampaignInfoSync').at(-1).camp
    assert(camp.filter((row) => row.status === 4 && row.star === 7).length > 150)
    assert(
        f
            .received(client, 'CSProtoEntrustInfoSync')
            .at(-1)
            .data.every((row) => row.entrust_star === 3),
    )
    for (const { key } of items) {
        assert.equal((await f.change(id, 'dungeons', key, 'delete')).status, 200, key)
        assert.equal((await f.change(id, 'dungeons', key, 'delete')).status, 409, key)
    }
    await client.barrier()
    assert.equal(f.received(client, 'CSProtoEntrustInfoSync').at(-1).data.length, 0)
})

test('single stages keep earned conditions, reach the online client and wait for a running dungeon', async (t) => {
    const f = await adminPanelFixture(t),
        { store } = f.server,
        name = 'admin-dungeons-online',
        id = f.create(name, setLevel(60)),
        client = await f.join(name)
    store.transact(id, 0, (state) => {
        // Conditions one and three met, in a timed run.
        state.materialDungeonRecords = {
            10101: {
                material_id: 10101,
                material_star: 5,
                success_time: '1700000000',
                difficulty_id: 1,
                success_count: 9,
                bestSoloTime: { stars: 2, start: 1700000000000, end: 1700000060000, elapsed: 60000 },
            },
        }
    })
    const record = () => f.state(id).materialDungeonRecords[10101]
    const saved = await f.change(id, 'dungeons', 'material', { stage10101: 3, stage10102: 0 })
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    assert.equal(saved.data.sync, 'enqueued')
    assert.deepEqual([record().material_star, record().success_count, record().bestSoloTime.stars], [7, 9, 2])
    await client.barrier()
    const infos = f.received(client, 'SCProtoDungeonMaterialInfoSync').at(-1).infos
    assert.deepEqual(
        infos.map((row) => [row.material_id, row.material_star]),
        [
            [10101, 7],
            [10102, 0],
        ],
    )
    assert.equal((await f.change(id, 'dungeons', 'material', { stage10101: 1 })).status, 200)
    assert.deepEqual([record().material_star, record().bestSoloTime], [1, undefined])
    assert.equal((await f.change(id, 'dungeons', 'material', { all: 2, stage10101: -1 })).status, 200)
    assert.equal(record(), undefined)
    assert.equal(f.state(id).materialDungeonRecords[20101].material_star, 3)
    await client.barrier()
    const removed = f
        .received(client, 'CSProtoMultiCampaignInfoSync')
        .at(-1)
        .camp.find((row) => row.dungeon_id === 3580)
    assert.deepEqual([removed.status, removed.star], [0, 0])
    store.transact(id, 0, (state) => {
        state.entrust = { records: {}, starRewards: {}, nextInstanceId: 2, run: { kind: 'material', instance_id: 1 } }
    })
    const busy = await f.change(id, 'dungeons', 'material', { stage10101: 1 })
    assert.deepEqual([busy.status, record()], [409, undefined])
    store.transact(id, 0, (state) => {
        delete state.entrust.run
    })
    for (const changes of [{ stage10101: 4 }, { stage1: 1 }, { all: 9 }, {}])
        assert.equal((await f.change(id, 'dungeons', 'material', changes)).status, 400, JSON.stringify(changes))
})

test('the home level changes without paying rewards now or later', async (t) => {
    const f = await adminPanelFixture(t),
        { game } = f.server,
        name = 'admin-home-level',
        id = f.create(name),
        client = await f.join(name),
        needs = homeLevelNeeds(game.tables),
        before = structuredClone(owned(f.state(id)))
    const saved = await f.change(id, 'progress', 'home', { level: 30 })
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    await client.barrier()
    const shown = f
        .received(client, 'CSProtoHomeSync')
        .map((row) => row.home_level_new_base)
        .findLast(Boolean)
    assert.deepEqual([shown.level, shown.exp ?? 0], [30, 0])
    assert.deepEqual(owned(f.state(id)), before)
    const draft = structuredClone(f.state(id))
    const next = game.tables.find('home_level', 31).level_reward
    assert.deepEqual(grantHomeExperience(game.tables, draft, needs[29]), next ? [next] : [], 'only the new level pays')
    assert.equal(draft.home.level, 31)
    assert.equal((await f.change(id, 'progress', 'home', { level: 5, exp: needs[4] })).status, 400)
    assert.equal((await f.change(id, 'progress', 'home', { level: 5, exp: needs[4] - 1 })).status, 200)
    const lower = structuredClone(f.state(id))
    assert.deepEqual(grantHomeExperience(game.tables, lower, 1), [], 'level 6 was passed before')
    assert.equal(lower.home.level, 6)
    assert.equal((await f.change(id, 'progress', 'home', { level: 100 })).status, 200)
    assert.equal((await f.change(id, 'progress', 'home', { level: 101 })).status, 400)
    await client.barrier()
    assert.equal((await client.call('EnterHome')).frame.error, 0)
    await f.change(id, 'progress', 'home', 'delete')
    assert.equal(f.state(id).home.level, 1)
})
