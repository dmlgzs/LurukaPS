import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { adminDuelHand } from '../src/admin-points.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('panel searches teleport destinations and runs tp and catchalways for an online player', async (t) => {
    const key = 'admin-commands-test-only-administrator-key'
    const server = await startServer(
        {
            ...configuration(),
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            adminEnabled: true,
            adminHost: '127.0.0.1',
            adminPort: 0,
            adminKey: key,
            database: ':memory:',
            diagnosticsFile: '',
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const client = await connectObtClient(server)
    t.after(async () => {
        await client.close()
        await server.close()
    })
    const { tables } = server.game,
        earlier = server.store.login('admin-commands-earlier', (id, open) =>
            seedPlayer(tables, id, open, { mode: 'normal' }),
        ).id,
        id = server.store.login('admin-commands-player', (id, open) =>
            seedPlayer(tables, id, open, { mode: 'normal' }),
        ).id
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const get = async (route) => (await fetch(origin + '/api/admin/' + route, { headers })).json()
    const execute = async (command, args, expectedOnline = true) => {
        const body = JSON.stringify({ playerId: id, expectedOnline, requestId: randomUUID(), command, args })
        const response = await fetch(origin + '/api/admin/execute', { method: 'POST', headers, body })
        return { status: response.status, data: await response.json() }
    }

    const all = await get('teleports')
    assert.equal(all.items.length, 30)
    assert(all.items[0].node && !all.items[0].warning, 'transfer nodes come first')
    const pages = await Promise.all(
        Array.from({ length: Math.ceil(all.total / 30) }, (_, index) => get('teleports?page=' + (index + 1))),
    )
    const rows = pages.flatMap((page) => page.items)
    assert.equal(new Set(rows.map((row) => row.id)).size, all.total)
    for (const row of rows) {
        const point = tables.find('world_borthpos', row.id)
        assert(row.name && row.map && tables.find('world_city', point.cityId), String(row.id))
        assert.equal(tables.position(point).point_id, row.id)
        assert.equal(!row.warning, [1, 3].includes(tables.find('world_city', point.cityId).type))
    }
    const found = await get('teleports?q=' + encodeURIComponent('融冬湖'))
    assert.equal(found.items[0].name, '融冬湖·星脉节点')
    assert.equal((await get('teleports?q=10110')).items[0].id, found.items[0].id)

    assert.equal((await execute('tp', ['10110'], false)).status, 409, 'teleporting needs an online player')
    assert.equal(await client.login('admin-commands-player'), id)
    const order = async (route) => (await get(route)).items.map((player) => player.id)
    assert.deepEqual(await order('players'), [earlier, id])
    assert.deepEqual(await order('players?online=first'), [id, earlier])
    const moved = await execute('tp', [String(found.items[0].id)])
    assert.equal(moved.status, 200, JSON.stringify(moved.data))
    assert.equal(moved.data.sync, 'enqueued')
    const { world } = server.store.load(id).state
    assert.deepEqual([world.map_id, world.point_id], [101, 10110])
    for (const [value, expected] of [
        ['on', /Guaranteed subsequent legal catches/],
        ['off', /override disabled/],
    ]) {
        const result = await execute('catchalways', [value])
        assert.equal(result.status, 200, JSON.stringify(result.data))
        assert.match(result.data.message, expected)
    }
    assert.deepEqual(await get(`players/${id}/duel-hand`), { active: false, items: [] })
    assert.equal((await execute('duelsp', ['500399'])).status, 400, 'no duel is running')
})

test('duel hand lists exactly the cards duelsp accepts', () => {
    const f = npcArenaFixture('admin-duel-hand-current')
    try {
        const hand = () => adminDuelHand(f.state(), (petId) => f.tables.find('pet', petId)?.name)
        f.prepare()
        assert.deepEqual(hand(), { active: false, items: [] })
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        const { active, items } = hand(),
            run = f.state().combat.npcDuel,
            listed = new Set(items.map((item) => item.id))
        assert(active && items.length > 0 && items.every((item) => item.name))
        for (const actor of Object.values(run.actors)) {
            const fill = () =>
                f.call('GMCommands', { cmds: [{ command: Buffer.from(`duelsp ${actor.uuid}`).toString('base64') }] })
            if (!listed.has(actor.uuid)) assert.throws(fill, actor.uuid)
            else {
                fill()
                assert(f.state().combat.entities[actor.uuid].sp > 0)
            }
        }
    } finally {
        f.close()
    }
})
