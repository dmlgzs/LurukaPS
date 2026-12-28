import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { ErrorCode } from '../src/error-codes.js'
import { OpeningSettings, openingSetting } from '../src/opening-settings.js'
import { activityLoginDayValue, recordActivityLoginDays } from '../src/activity-login-days.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

test('panel openings switch activities and pools on and off, follow their times and refresh online players', async (t) => {
    const key = 'admin-openings-test-only-administrator-key'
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
    const { game } = server,
        { tables } = game
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const item = async (kind, id) => {
        const { items } = await (await fetch(`${origin}/api/admin/openings?kind=${kind}`, { headers })).json()
        return items.find((row) => row.id === id)
    }
    const save = async (kind, id, opening, { revision, requestId = randomUUID() } = {}) => {
        revision ??= (await item(kind, id)).revision
        const body = JSON.stringify({ requestId, kind, id, revision, opening })
        const response = await fetch(origin + '/api/admin/opening', { method: 'POST', headers, body })
        return { status: response.status, data: await response.json() }
    }
    const saved = async (...args) => {
        const result = await save(...args)
        assert.equal(result.status, 200, JSON.stringify(result.data))
        return result.data
    }
    const id = await client.login('admin-openings-player')
    const entry = (name) => server.protocol.byName.get(name)
    // The refresh is complete once its last message has arrived.
    const refreshed = async (action) => {
        const from = client.trace.length
        await action()
        const last = entry('CSProtoActivitySync').id
        const deadline = Date.now() + 8000
        while (!client.trace.slice(from).some((frame) => frame.id === last)) {
            assert(Date.now() < deadline, 'Online player was not refreshed')
            await new Promise((resolve) => setTimeout(resolve, 20))
        }
        const read = (name) => {
            const frame = client.trace.slice(from).find((row) => row.id === entry(name).id)
            assert(frame, name)
            return server.protocol.decode(entry(name).rsp, frame.payload)
        }
        const times = new Map(read('CSProtoSyncCommonTimeConf').data_list.map((row) => [row.time_id, row]))
        const sync = read('CSProtoActivitySync')
        read('CSProtoGachaData')
        return {
            range: (timeId) => [Number(times.get(timeId).start_time), Number(times.get(timeId).end_time)],
            conf: (activity) => sync.confs.find((row) => row.activity_id === activity),
            deleted: sync.del_activitys ?? [],
        }
    }
    const now = game.clock(),
        activity = tables.find('game_events', 350001),
        pool = tables.get('gacha').find((row) => row.gachaId === 1001)
    const draw = async () => {
        const request = client.send('GachaDraw', { pool_id: pool.gachaId, draw_count: 1 })
        return (await client.wait(entry('CSProtoGachaDraw').id, request.seq)).error
    }

    const initial = await item('activity', activity.id)
    assert.deepEqual([initial.status, initial.custom, initial.enabled], ['active', false, true])
    assert.deepEqual(game.activities.window(activity, now), game.activities.tableWindow(activity, now))
    for (const opening of [
        {},
        { enabled: 1 },
        { enabled: true, startsAt: -1 },
        { enabled: true, endsAt: 0x100000000 },
        { enabled: true, startsAt: now + 10, endsAt: now + 10 },
        { enabled: true, startsAt: 0xfffffff0 },
    ])
        assert.equal((await save('activity', activity.id, opening)).status, 400, JSON.stringify(opening))
    assert.equal((await save('activity', 1, { enabled: false }, { revision: 0 })).status, 404)
    assert.equal((await save('shop', activity.id, { enabled: false }, { revision: 0 })).status, 400)
    assert.equal((await save('activity', activity.id, null)).status, 409)

    // Login days counted before the edits.
    const state = structuredClone(server.store.load(id).state)
    delete state.activityLoginDays
    const tokens = tables
            .get('game_events_reward')
            .findLast((row) => row.groupId === activity.id)
            .finishCondition.split('|')
            .map(Number),
        days = (at = now) => activityLoginDayValue(game.activities, state, tokens, activity.id, at)
    assert(recordActivityLoginDays(game.activities, state, now))
    assert.equal(days(), 1)

    // Off: published as ended, never as deleted, and refused by the server.
    const requestId = randomUUID()
    const off = await refreshed(() => saved('activity', activity.id, { enabled: false }, { requestId, revision: 0 }))
    assert(off.range(activity.timelimit)[1] < now)
    assert(off.conf(activity.id).end_time < now)
    assert(!off.deleted.includes(activity.id))
    assert.equal((await item('activity', activity.id)).status, 'disabled')
    assert.equal(game.activities.active(activity, server.store.load(id).state, now), false)
    const repeated = await save('activity', activity.id, { enabled: false }, { requestId, revision: 0 })
    assert.equal(repeated.data.repeated, true)
    assert.equal((await save('activity', activity.id, { enabled: true }, { revision: 0 })).status, 409)
    assert.equal(days(), 0)

    // On again with an end: the days counted before are still there.
    const until = now + 86400
    const on = await refreshed(() => saved('activity', activity.id, { enabled: true, endsAt: until }))
    assert.deepEqual(on.range(activity.timelimit), [initial.defaults.start, until])
    assert.equal(on.conf(activity.id).end_time, until)
    assert.equal(days(), 1)
    assert.equal(days(until + 1), 0)
    assert(recordActivityLoginDays(game.activities, state, now + 86000))
    assert.equal(days(now + 86000), 2)
    await saved('activity', activity.id, null)
    assert.equal((await item('activity', activity.id)).custom, false)
    assert.deepEqual(game.activities.window(activity, now), game.activities.tableWindow(activity, now))

    // Empty times keep exactly the default ones, also after switching off and on.
    for (const [kind, target, current] of [
        ['activity', activity.id, () => game.activities.window(activity, now)],
        ['gacha', pool.gachaId, () => game.gacha.openings().find((row) => row.id === pool.gachaId).window],
    ]) {
        const usual = current(),
            { defaults } = await item(kind, target)
        await saved(kind, target, { enabled: false })
        await saved(kind, target, { enabled: true, startsAt: 0, endsAt: 0 })
        assert.deepEqual(current(), usual, kind)
        assert.deepEqual((await item(kind, target)).defaults, defaults)
        await saved(kind, target, null)
        assert.deepEqual(current(), usual, kind)
    }

    // Permanent entries can only be switched; stored times have no effect on them.
    const listed = async (kind) =>
        (await (await fetch(`${origin}/api/admin/openings?kind=${kind}`, { headers })).json()).items
            .filter((row) => row.permanent)
            .map((row) => row.id)
    assert.deepEqual(await listed('activity'), [3001, 4001, 5001, 15001, 70001, 70002, 220001, 290001])
    assert.deepEqual(await listed('gacha'), [8001, 9001, 10001])
    for (const [kind, target, current] of [
        ['activity', 3001, () => game.activities.window(tables.find('game_events', 3001), now)],
        ['gacha', 9001, () => game.gacha.openings().find((row) => row.id === 9001).window],
    ]) {
        const usual = current()
        for (const times of [{ startsAt: now + 60 }, { endsAt: now + 60 }]) {
            const refused = await save(kind, target, { enabled: true, ...times })
            assert.deepEqual([refused.status, /^永久开放的/.test(refused.data.message)], [400, true])
        }
        await saved(kind, target, { enabled: false })
        assert.equal((await item(kind, target)).status, 'disabled')
        game.openings.save(kind, target, { enabled: true, starts_at: now + 60, ends_at: now + 90, revision: 2 })
        assert.deepEqual(current(), usual)
        const { startsAt, endsAt, status } = await item(kind, target)
        assert.deepEqual([startsAt, endsAt, status], [0, 0, 'active'])
        await saved(kind, target, null)
    }

    // The cultivation ranking keeps its own calendar while times are set.
    const cult = tables.get('game_events').find((row) => row.type === 60)
    await saved('activity', cult.id, { enabled: true, startsAt: now - 100, endsAt: until })
    assert.deepEqual(
        [game.activities.window(cult, now).start_time, game.activities.tableWindow(cult, now).start_time],
        [now - 100, 0],
    )

    // Pools: closed ones cannot be drawn; the client reads the same calendar.
    assert.notEqual(await draw(), ErrorCode.GachaPoolIsNotOpen)
    const closed = await refreshed(() => saved('gacha', pool.gachaId, { enabled: false }))
    assert.deepEqual(closed.range(pool.timelimit), [0, 0])
    assert.equal(await draw(), ErrorCode.GachaPoolIsNotOpen)
    await saved('gacha', pool.gachaId, { enabled: true, startsAt: now + 3600, endsAt: now + 7200 })
    assert.equal((await item('gacha', pool.gachaId)).status, 'pending')
    assert.equal(await draw(), ErrorCode.GachaPoolIsNotOpen)

    // An automatic opening reaches online players without a request.
    const soon = game.clock() + 3
    await refreshed(() => saved('gacha', pool.gachaId, { enabled: true, startsAt: soon, endsAt: soon + 3 }))
    assert.equal(game.openings.nextChange(soon - 1), soon)
    assert.equal(game.openings.nextChange(soon), soon + 4)
    await refreshed(() => {})
    assert(game.clock() >= soon)
    assert.notEqual(await draw(), ErrorCode.GachaPoolIsNotOpen)
    await refreshed(() => {})
    assert.equal((await item('gacha', pool.gachaId)).status, 'expired')
    assert.equal(await draw(), ErrorCode.GachaPoolIsNotOpen)

    // A restart reads the same settings back.
    const reopened = {}
    new OpeningSettings(server.store.db, reopened)
    for (const [kind, target] of [
        ['gacha', pool.gachaId],
        ['activity', cult.id],
        ['activity', activity.id],
    ])
        assert.deepEqual(openingSetting(reopened, kind, target), openingSetting(tables, kind, target))
    const records = await (await fetch(origin + '/api/admin/operations', { headers })).json()
    assert.deepEqual(
        records.items.map((row) => row.command.replace('opening-', '')),
        [
            ...['set', 'set', 'set', 'set'],
            ...['reset', 'set', 'reset', 'set'],
            ...['reset', 'set', 'set', 'reset', 'set', 'set'],
            ...['reset', 'set', 'set'],
        ],
    )
})
