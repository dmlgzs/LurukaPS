import test from 'node:test'
import assert from 'node:assert/strict'
import { adminPanelFixture } from './helpers/admin-panel-fixture.js'

const HERO = 1001,
    HERO_TWIN = 1002, // Counts the same guarantees.
    NOVICE = 8001

test('edited guarantees are shared, reach an online player and decide the next draw', async (t) => {
    const f = await adminPanelFixture(t),
        { game } = f.server,
        name = 'admin-gacha-online',
        id = f.create(name),
        client = await f.join(name)
    const ticket = game.tables.find('gacha_type', 1).costItem
    const granted = await f.request('execute', {
        playerId: id,
        expectedOnline: true,
        requestId: crypto.randomUUID(),
        command: 'item',
        args: [String(ticket), '50'],
    })
    assert.equal(granted.status, 200, JSON.stringify(granted.data))
    const { items } = await f.list(id, 'gacha')
    assert.equal(items.length, game.tables.get('gacha').length)
    assert.equal(items[0].detail, '五星 0/90 · 四星 0/10 · 累计 0 抽')
    // Guarantees without a draw count, such as the free first choice, are left out.
    assert.deepEqual((await f.item(id, 'gacha', 9001)).values, { pity901: 0, pity903: 0 })
    assert.equal((await f.change(id, 'gacha', HERO, { pity101: 90 })).status, 400)
    assert.equal((await f.change(id, 'gacha', HERO, { pity101: 0 })).status, 400)

    const before = structuredClone(f.state(id).gacha)
    const saved = await f.change(id, 'gacha', HERO, { pity101: 89, pity103: 4 })
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    assert.equal(saved.data.sync, 'enqueued')
    assert.equal(saved.summary.at(-1)[0], '同时修改')
    assert.deepEqual((await f.item(id, 'gacha', HERO_TWIN)).values, { pity101: 89, pity103: 4 })
    assert.deepEqual((await f.item(id, 'gacha', 2001)).values, { pity201: 0, pity203: 0 })
    assert.deepEqual(f.state(id).gacha.history, before.history)
    await client.barrier()
    const shown = f.received(client, 'CSProtoGachaData').at(-1).gacha_pools
    for (const pool of [HERO, HERO_TWIN]) {
        const { pity } = shown.find((row) => row.gacha_pool.pool_id === pool)
        assert.equal(pity.find((row) => row.pity_id === 101).pity_count, 89)
    }

    // Pools need not be open today; what matters is the draw itself.
    const pool = [HERO, HERO_TWIN].find((row) =>
        game.gacha.engine().open(game.gacha.engine().catalog.configuration(row), game.clock()),
    )
    assert(pool, 'one hero pool is open by default')
    const draw = await client.call('GachaDraw', { pool_id: pool, draw_count: 1 })
    assert.equal(draw.frame.error, 0)
    const up = game.tables
        .get('gacha_pool')
        .find((row) => row.gachaId === pool)
        .UP_hero_SSR.split('|')
        .map((item) => Number(item.split('#')[1]))
    assert(up.includes(f.state(id).gacha.history.at(-1).item[0].item_id), JSON.stringify(f.state(id).gacha.history))
    assert.deepEqual((await f.item(id, 'gacha', HERO)).values, { pity101: 0, pity103: 0 })
})

test('offline edits survive storage and login, clear in one step and skip a used up guarantee', async (t) => {
    const f = await adminPanelFixture(t),
        { game, store } = f.server,
        name = 'admin-gacha-offline',
        id = f.create(name, (state) => {
            game.gacha.snapshot(state)
            const entry = state.gacha.pools[NOVICE]
            entry.pity.find((row) => row.pity_id === 801).is_completed = true
            entry.gacha_pool.triggered_special_rules = [801]
        })
    assert.deepEqual((await f.item(id, 'gacha', NOVICE)).values, { pity803: 0 })
    assert.equal((await f.change(id, 'gacha', 10001, { pity1001: 40, pity1003: 9 })).status, 200)
    store.flushPending()
    const client = await f.join(name)
    await client.barrier()
    assert.deepEqual((await f.item(id, 'gacha', 10001)).values, { pity1001: 40, pity1003: 9 })
    const shown = f.received(client, 'CSProtoGachaData').at(-1).gacha_pools
    assert.equal(
        shown.find((row) => row.gacha_pool.pool_id === 10001).pity.find((row) => row.pity_id === 1001).pity_count,
        40,
    )
    assert.equal((await f.change(id, 'gacha', 10001, 'delete')).status, 200)
    assert.deepEqual((await f.item(id, 'gacha', 10001)).values, { pity1001: 0, pity1003: 0 })
    assert.equal((await f.change(id, 'gacha', 10001, 'delete')).status, 409)
})
