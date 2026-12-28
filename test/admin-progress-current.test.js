import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { selectedWorldDifficulty } from '../src/world-difficulty-catalogue.js'
import { adminPanelFixture } from './helpers/admin-panel-fixture.js'

const VILLAGE = 10

test('online progress edits reach the client, stay within the tables and the game goes on from them', async (t) => {
    const f = await adminPanelFixture(t),
        { game } = f.server,
        name = 'admin-progress-online',
        id = f.create(name),
        client = await f.join(name)
    const pass = () => prepareBattlePass(game.tables, structuredClone(f.state(id)), game.clock()).ledger
    assert.deepEqual(
        (await f.list(id, 'progress')).items.map((row) => row.key),
        ['battlePass', 'home', 'reputation', 'world'],
    )
    const raised = await f.change(id, 'progress', 'battlePass', { level: 10, exp: 999 })
    assert.equal(raised.status, 200, JSON.stringify(raised.data))
    assert.equal(raised.data.sync, 'enqueued')
    await client.barrier()
    assert.equal(f.received(client, 'SCProtoBattlePassLevelExpPaySync').at(-1).level, 10)
    assert.equal((await client.call('BattlePassGetLevelReward', { level: 9 })).frame.error, 0)
    assert.equal((await client.call('BattlePassGetLevelReward', { level: 3 })).frame.error, 0)
    assert.equal(
        (await client.call('BattlePassGetLevelReward', { level: 11 })).frame.error,
        ErrorCode.BattlePassLevelExceeded,
    )
    assert.equal((await f.change(id, 'progress', 'battlePass', { level: 5 })).status, 200)
    assert.deepEqual([pass().level, pass().exp, pass().free], [5, 999, [3]])
    for (const changes of [{ level: 0 }, { level: 71 }, { exp: 1000 }, { pay_state: 2 }])
        assert.equal((await f.change(id, 'progress', 'battlePass', changes)).status, 400, JSON.stringify(changes))

    const reputation = await f.change(id, 'progress', 'reputation', {
        ['level' + VILLAGE]: 3,
        ['value' + VILLAGE]: 100,
    })
    assert.equal(reputation.status, 200, JSON.stringify(reputation.data))
    await client.barrier()
    const shown = f
        .received(client, 'CSProtoReputationInfo')
        .at(-1)
        .infos.find((row) => row.rep_id === VILLAGE)
    assert.deepEqual([shown.level, shown.value], [3, 100])
    assert.equal(f.state(id).reputations[VILLAGE].total, 180 + 240 + 100)
    assert.equal((await f.change(id, 'progress', 'reputation', { ['level' + VILLAGE]: 4 })).status, 200)
    assert.equal(f.state(id).reputations[VILLAGE].value, 0, 'a new level starts empty')
    assert.equal((await f.change(id, 'progress', 'reputation', { ['value' + VILLAGE]: 5 })).status, 400)

    const world = await f.change(id, 'progress', 'world', { map100: 4, worldLevel: 7 })
    assert.equal(world.status, 200, JSON.stringify(world.data))
    assert.match(world.summary[0][1], /未解锁/)
    await client.barrier()
    assert.equal(f.received(client, 'CSProtoWorldMapLevelSync').at(-1).cur_level, 7)
    assert.equal(
        f
            .received(client, 'SCProtoWorldDifficultyInfo')
            .at(-1)
            .infos.find((row) => row.map_id === 100).difficulty,
        4,
    )
    assert.equal(selectedWorldDifficulty(game.tables, f.state(id), 100), 4)
    // Unlocking is still up to the tasks.
    const higher = await client.call('WorldDifficultySwitch', { map_id: 100, difficulty: 5 })
    assert.equal(higher.frame.error, ErrorCode.WorldDifficultyNotEnough)
    assert.equal((await f.change(id, 'progress', 'world', { map100: 8 })).status, 400)
})

test('offline progress survives storage and login and goes back to the start', async (t) => {
    const f = await adminPanelFixture(t),
        name = 'admin-progress-offline',
        id = f.create(name)
    const wanted = {
        battlePass: { level: 70, exp: 0 },
        reputation: { level10: 4, level11: 2, value11: 239 },
        world: { map100: 7, map101: 3, worldLevel: 5 },
    }
    for (const [key, changes] of Object.entries(wanted)) {
        const saved = await f.change(id, 'progress', key, changes.exp === 0 ? { level: 70 } : changes)
        assert.equal(saved.status, 200, key + JSON.stringify(saved.data))
    }
    f.server.store.flushPending()
    const client = await f.join(name)
    await client.barrier()
    for (const [key, changes] of Object.entries(wanted)) {
        const { values } = await f.item(id, 'progress', key)
        for (const [field, value] of Object.entries(changes)) assert.equal(values[field], value, field)
        const reset = await f.change(id, 'progress', key, 'delete')
        assert.equal(reset.status, 200, key + JSON.stringify(reset.data))
        assert.equal((await f.change(id, 'progress', key, 'delete')).status, 409)
    }
    assert.equal(selectedWorldDifficulty(f.server.game.tables, f.state(id), 101), 2)
})
