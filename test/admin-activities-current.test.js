import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { recordActivityLoginDays, activityLoginDayValue } from '../src/activity-login-days.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

async function fixture(t) {
    const key = 'admin-activities-test-only-administrator-key'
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
    const clients = []
    t.after(async () => {
        for (const client of clients) await client.close()
        await server.close()
    })
    const { game, store, protocol } = server
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const request = async (route, body) => {
        const response = await fetch(origin + '/api/admin/' + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json() }
    }
    // Every activity is unlocked, so what decides is only its own progress.
    const create = (name) => {
        const { id } = store.login(name, (id, open) => seedPlayer(game.tables, id, open, { mode: 'normal' }))
        store.transact(id, 0, (state) => {
            state.player.basic_info.lv = 60
            state.tasks = []
            state.taskRecords = game.tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
            delete state.pendingTaskScene
            delete state.pendingTaskStorySync
            game.systemUnlocks.prepare(state)
        })
        return id
    }
    return {
        server,
        request,
        create,
        state: (id) => store.load(id).state,
        join: async (name) => {
            const client = await connectObtClient(server)
            clients.push(client)
            await client.login(name)
            return client
        },
        item: async (id, activity) => (await request(`players/${id}/assets?kind=activities&key=${activity}`)).data,
        change: async (id, activity, changes) => {
            const route = `players/${id}/`,
                { version } = (await request(`${route}assets?kind=activities&key=${activity}`)).data
            const operation = {
                kind: 'activities',
                key: String(activity),
                ...(changes ? { action: 'update', changes } : { action: 'delete' }),
            }
            const preview = await request(route + 'asset-preview', { version, operation })
            if (preview.status !== 200) return preview
            const saved = await request(route + 'account-commit', {
                token: preview.data.token,
                confirmed: true,
                requestId: randomUUID(),
            })
            return { ...saved, summary: preview.data.summary }
        },
        // The newest row of one activity the client was sent.
        published: (client, activity) => {
            const sync = protocol.byName.get('CSProtoActivitySync')
            return client.trace
                .filter((frame) => frame.id === sync.id)
                .flatMap((frame) => protocol.decode(sync.rsp, frame.payload).activitys ?? [])
                .findLast((row) => row.id === activity)
        },
    }
}

test('every activity field can be edited offline, is read back and survives storage and login', async (t) => {
    const f = await fixture(t),
        { game, store } = f.server,
        name = 'admin-activities-offline',
        id = f.create(name)
    const { items } = (await f.request(`players/${id}/assets?kind=activities`)).data
    assert.equal(items.length, 17)
    assert(!items.some((row) => row.key === '9001'), 'cards without stored progress are not listed')
    const expected = new Map()
    for (const { key } of items) {
        const { item } = await f.item(id, key)
        assert(item.fields.length > 0, key)
        const changes = {}
        for (const [index, field] of item.fields.entries())
            if (field.key === 'signDays') changes.signDays = 4
            else if (field.key === 'signClaimed') changes.signClaimed = 2
            else if (field.type === 'boolean') changes[field.key] = !item.values[field.key]
            else if (field.type === 'select') changes[field.key] = field.options.at(1 + (index % 2)).id
            else changes[field.key] = Math.min(field.max, 3)
        const saved = await f.change(id, key, changes)
        assert.equal(saved.status, 200, key + JSON.stringify(saved.data))
        assert.equal(saved.summary.length, 1 + item.fields.length, key)
        expected.set(key, { ...item.values, ...changes })
        assert.deepEqual((await f.item(id, key)).item.values, expected.get(key), key)
    }
    store.flushPending()
    const client = await f.join(name)
    // Login neither rejects nor adjusts any of the edited progress.
    for (const [key, values] of expected) assert.deepEqual((await f.item(id, key)).item.values, values, key)
    assert.equal(f.published(client, 2001).data.daily_sign.count, 4)
    assert.equal(f.published(client, 2001).data.daily_sign.reward_count, 2)
    assert.equal(f.published(client, 2002).data.version_sign.count, 4)
    assert(f.published(client, 4001).rewards.every((row) => row.state === 2))

    // The day after, signing and login days continue from the edited count.
    const state = structuredClone(f.state(id)),
        tomorrow = game.clock() + 86400
    assert.equal(
        game.activities.prepareEntry(state, game.tables.find('game_events', 2001), tomorrow).data.daily_sign.count,
        5,
    )
    const tokens = [16083, 100018, 3]
    assert.equal(activityLoginDayValue(game.activities, state, tokens, 350001, game.clock()), 3)
    recordActivityLoginDays(game.activities, state, tomorrow)
    assert.equal(activityLoginDayValue(game.activities, state, tokens, 350001, tomorrow), 4)
})

test('unclaimed activity rewards can be claimed again and edits reach an online player within limits', async (t) => {
    const f = await fixture(t),
        { server } = f,
        { protocol } = server,
        name = 'admin-activities-online',
        id = f.create(name),
        client = await f.join(name)
    const reward = 40010101,
        ack = protocol.byName.get('CSProtoActivityReward').id
    const claim = async () => {
        const { seq } = client.send('ActivityReward', { activity_id: 4001, reward_id_list: [reward] }),
            frame = await client.wait(ack, seq)
        assert.equal(frame.error, 0)
        return protocol.decode(protocol.byId.get(ack).rsp, frame.payload).rewards?.length ?? 0
    }
    assert.match((await f.item(id, 4001)).item.fields[0].label, /LV10.+已达成$/)
    assert(await claim())
    assert.equal(await claim(), 0)
    assert.equal((await f.change(id, 4001, { ['reward' + reward]: false })).data.sync, 'enqueued')
    await client.barrier()
    assert.equal(f.published(client, 4001).rewards.find((row) => row.id === reward).state, 1)
    assert(await claim())

    for (const [activity, changes] of [
        [2001, { signDays: 8 }],
        [2001, { signDays: 1, signClaimed: 2 }],
        [70001, { targetDay: 0 }],
        [70001, { target10102: 3 }],
        [4001, { ['reward' + reward]: 1 }],
        [4001, { unknown: true }],
        [350001, { loginDays: -1 }],
    ])
        assert.equal((await f.change(id, activity, changes)).status, 400, JSON.stringify(changes))

    // Unmet targets are judged again; the player has met this one.
    assert.equal((await f.change(id, 70001, { target10102: 2 })).status, 200)
    assert.equal((await f.change(id, 70001, { target10102: 0 })).status, 200)
    assert.equal((await f.item(id, 70001)).item.values.target10102, 1)

    // Reset: at once for most, after leaving the game for cultivation and challenges.
    assert.equal((await f.change(id, 2001, { signDays: 5, signClaimed: 5 })).status, 200)
    assert.equal((await f.change(id, 2001)).status, 200)
    await client.barrier()
    assert.deepEqual(
        [f.published(client, 2001).data.daily_sign.count, f.published(client, 2001).data.daily_sign.reward_count],
        [1, 0],
    )
    for (const activity of [60001, 10001]) {
        assert.equal((await f.item(id, activity)).item.onlineDelete, false)
        assert.equal((await f.change(id, activity)).status, 409)
    }
    await client.close()
    while (server.admin.gm.online(id)) await new Promise((resolve) => setTimeout(resolve, 20))
    server.store.transact(id, 0, (state) => {
        state.activities[60001].growup.guid = String((BigInt(id) << 32n) | 7n)
    })
    const reset = await f.change(id, 60001)
    assert.equal(reset.status, 200, JSON.stringify(reset.data))
    assert.equal(f.state(id).activities[60001].growup, undefined)
    assert.equal(f.state(id).activities[60001].nextGrowupGuid, 8, 'used run identities stay reserved')
    assert.equal((await f.change(id, 60001)).status, 409, 'nothing is left to reset')
    server.store.transact(id, 0, (state) => {
        state.cultTrial = { activity_id: 60001 }
        state.activities[60001].claims = [600010101]
    })
    assert.equal((await f.change(id, 60001)).status, 409)
    server.store.transact(id, 0, (state) => {
        delete state.cultTrial
    })
    await f.join(name)
})

test('a server-wide reset clears one activity for everyone once and reports players it could not reach', async (t) => {
    const f = await fixture(t),
        { server } = f
    const names = ['reset-online', 'reset-offline', 'reset-untouched'],
        ids = names.map(f.create)
    const reward = 'reward40010101'
    for (const id of ids.slice(0, 2)) assert.equal((await f.change(id, 4001, { [reward]: true })).status, 200)
    const client = await f.join(names[0]),
        requestId = randomUUID()
    for (const body of [{ requestId, id: 9001 }, { requestId: 'x', id: 4001 }, { requestId }])
        assert((await f.request('activity-reset-all', body)).status >= 400, JSON.stringify(body))
    const untouched = structuredClone(f.state(ids[2]).activities)
    const done = await f.request('activity-reset-all', { requestId, id: 4001 })
    assert.equal(done.status, 200, JSON.stringify(done.data))
    assert.deepEqual([done.data.sent, done.data.failed, done.data.total], [2, 0, 3])
    for (const id of ids) assert.equal((await f.item(id, 4001)).item.values[reward], false)
    assert.deepEqual(f.state(ids[2]).activities, untouched)
    await client.barrier()
    assert.notEqual(f.published(client, 4001).rewards[0].state, 2)
    assert.equal((await f.request('activity-reset-all', { requestId, id: 4001 })).data.repeated, true)
    assert.equal((await f.request('activity-reset-all', { requestId, id: 2001 })).status, 409)

    // Cultivation needs the player to be offline; the others are still done.
    const growup = await f.request('activity-reset-all', { requestId: randomUUID(), id: 60001 })
    assert.equal(growup.data.failed, 1)
    assert.match(growup.data.message, new RegExp(`UID ${ids[0]}：玩家在线`))
    const { items } = (await f.request('openings?kind=activity')).data
    assert.deepEqual(
        [4001, 9001].map((id) => items.find((row) => row.id === id).resettable),
        [true, false],
    )
    assert.equal(server.admin.gm.records(1).items.filter((row) => row.command === 'activity-reset-all').length, 2)
})
