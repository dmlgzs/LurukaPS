import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { Store } from '../src/store.js'

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-admin-'))
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'reward-source.jsonl')
process.env.LURUKAPS_DIAGNOSTICS_FILE = path.join(artifacts, 'diagnostics.jsonl')
const [
    { configuration },
    { startServer },
    { seedPlayer },
    { gmRosterCatalogue, gmHeroRewards },
    { connectObtClient },
    { validateAdminConfig },
] = await Promise.all([
    import('../src/config.js'),
    import('../src/server.js'),
    import('../src/player.js'),
    import('../src/gm-roster-catalogue.js'),
    import('./helpers/obt-tcp-client.js'),
    import('../src/admin-server.js'),
])
const key = 'test-only-administrator-key-32-bytes-minimum'
const logger = { info() {}, warn() {} }
function config(overrides = {}) {
    return {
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
        ...overrides,
    }
}
function account(server, openId = randomUUID()) {
    return server.store.login(openId, (id, open) => seedPlayer(server.game.tables, id, open, { mode: 'normal' })).id
}
async function browser(server) {
    const origin = `http://127.0.0.1:${server.admin.server.address().port}`
    let cookie = '',
        csrf = ''
    const request = async (route, body, extra = {}) => {
        const response = await fetch(origin + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
                origin,
                cookie,
                'content-type': 'application/json',
                'x-csrf-token': csrf,
                connection: 'close',
                ...extra,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        const data = await response.json()
        return { status: response.status, data, response }
    }
    const login = await request('/api/admin/login', { key })
    assert.equal(login.status, 200)
    cookie = login.response.headers.get('set-cookie').split(';')[0]
    csrf = login.data.csrf
    return {
        request,
        origin,
        cookie,
        csrf,
        execute: (playerId, command, args, expectedOnline = false, requestId = randomUUID()) =>
            request('/api/admin/execute', { playerId, command, args: args.map(String), expectedOnline, requestId }),
    }
}

test(
    'v5 HTTP admin waits for the active batch without blocking and rechecks logout before writing',
    { timeout: 30000 },
    async (t) => {
        const database = path.join(artifacts, 'admin-wait.sqlite')
        new Store(database, { layoutVersion: 5 }).close()
        const server = await startServer(config({ database }), logger)
        const { store } = server
        const send = Worker.prototype.postMessage
        let release
        try {
            const id = account(server)
            const first = await browser(server),
                other = await browser(server)
            const start = store.load(id).state.player.basic_info.gold
            t.mock.method(Worker.prototype, 'postMessage', function (msg, ...args) {
                if (msg?.batchId && !release) {
                    release = () => send.call(this, msg, ...args)
                    return
                }
                return send.call(this, msg, ...args)
            })
            const reached = Promise.withResolvers(),
                wait = store.afterFlush.bind(store)
            t.mock.method(store, 'afterFlush', (operation) => {
                reached.resolve()
                return wait(operation)
            })
            store.transact(
                id,
                11073,
                (s) => {
                    s.testMarker = 123
                },
                { defer: true },
            )
            const flight = store.flushDeferred()
            assert(release)
            const pending = first.execute(id, 'gold', [5])
            await reached.promise
            assert.equal((await first.request('/api/admin/logout', {})).status, 200)
            const next = other.execute(id, 'gold', [7])
            assert.equal(store.load(id).state.player.basic_info.gold, start)
            release()
            release = null
            await flight
            assert.equal((await pending).status, 401)
            assert.equal((await next).status, 200)
            const after = store.load(id).state
            assert.equal(after.player.basic_info.gold, start + 7)
            assert.equal(after.testMarker, 123)
            assert.equal((await other.request('/api/admin/operations')).data.total, 1)
        } finally {
            release?.()
            await server.close()
        }
    },
)
test('admin is opt-in; invalid enabled credentials fail before listeners; config exposes defaults', async () => {
    validateAdminConfig(config({ adminEnabled: false, adminKey: '' }))
    assert.throws(() => validateAdminConfig(config({ adminKey: 'short' })), /32/)
    await assert.rejects(startServer(config({ adminKey: '' }), logger), /32/)
    const server = await startServer(config({ adminEnabled: false }), logger)
    try {
        assert.equal(server.admin, null)
    } finally {
        await server.close()
    }
    const names = [
        'LURUKAPS_ADMIN_ENABLED',
        'AZUR_ADMIN_ENABLED',
        'LURUKAPS_ADMIN_HOST',
        'AZUR_ADMIN_HOST',
        'LURUKAPS_ADMIN_PORT',
        'AZUR_ADMIN_PORT',
        'LURUKAPS_ADMIN_KEY',
        'AZUR_ADMIN_KEY',
    ]
    const previous = names.map((name) => process.env[name])
    try {
        for (const name of names) delete process.env[name]
        assert.equal(configuration().adminEnabled, false)
        assert.equal(configuration().adminHost, '127.0.0.1')
        assert.equal(configuration().adminPort, 20003)
        process.env.LURUKAPS_ADMIN_ENABLED = '1'
        process.env.LURUKAPS_ADMIN_KEY = key
        assert.equal(configuration().adminEnabled, true)
        assert.equal(configuration().adminKey, key)
    } finally {
        names.forEach((name, index) => {
            if (previous[index] === undefined) delete process.env[name]
            else process.env[name] = previous[index]
        })
    }
})

test('authentication, CSRF, origin, rate limit, safe static files and pending-state player queries', async () => {
    const server = await startServer(config(), logger)
    try {
        const base = `http://127.0.0.1:${server.admin.server.address().port}`
        for (const route of [
            'players',
            'overview',
            'resources',
            'resource-categories',
            'commands',
            'operations',
            'players/1',
        ])
            assert.equal((await fetch(`${base}/api/admin/${route}`)).status, 401)
        const html = await fetch(base + '/gm/')
        assert.equal(html.status, 200)
        assert.match(await html.text(), /LurukaPS · GM/)
        assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/)
        assert.equal((await fetch(base + '/gm/%2e%2e%2fpackage.json')).status, 400)
        const artwork = await fetch(base + '/gm/assets/luruka-ai-mascot-v2.webp')
        assert.equal(artwork.status, 200)
        assert.equal(artwork.headers.get('content-type'), 'image/webp')
        const avatar = await fetch(base + '/gm/assets/starborn-female-avatar-v1.webp')
        assert.equal(avatar.status, 200)
        assert.equal(avatar.headers.get('content-type'), 'image/webp')
        const wordmark = await fetch(base + '/gm/assets/lurukaps-wordmark.svg')
        assert.equal(wordmark.status, 200)
        assert.equal(wordmark.headers.get('content-type'), 'image/svg+xml')
        assert.equal((await fetch(base + '/gm/assets/SOURCES.md')).status, 404)
        const b = await browser(server),
            id = account(server)
        assert.match(b.cookie, /lurukaps_admin=/)
        server.store.transact(
            id,
            0,
            (state) => {
                state.player.basic_info.name = Buffer.from('<script>测试玩家</script>').toString('base64')
                state.player.basic_info.gold = 17
            },
            { defer: true },
        )
        const players = await b.request('/api/admin/players?q=' + encodeURIComponent('测试玩家'))
        assert.equal(players.data.items[0].gold, 17)
        assert.equal(players.data.items[0].id, id)
        assert.equal(players.data.items[0].online, false)
        assert(!JSON.stringify(players.data).includes('open_id'))
        const resources = await b.request('/api/admin/resources?type=3&q=300000')
        assert(resources.data.items.some((row) => row.id === 300000 && row.name))
        const command = { playerId: id, command: 'gold', args: ['10'], expectedOnline: false, requestId: randomUUID() }
        assert.equal((await b.request('/api/admin/execute', command, { origin: 'http://evil.invalid' })).status, 403)
        assert.equal((await b.request('/api/admin/execute', command, { 'x-csrf-token': 'wrong' })).status, 403)
        assert.equal((await b.request('/api/admin/players?page=-1')).status, 400)
        assert.equal((await b.request('/api/admin/logout', {})).status, 200)
        assert.equal((await b.request('/api/admin/session')).status, 401)
        for (let i = 0; i < 5; i++) assert.equal((await b.request('/api/admin/login', { key: 'wrong' })).status, 401)
        assert.equal((await b.request('/api/admin/login', { key })).status, 429)
    } finally {
        await server.close()
    }
})

test('resource catalogue uses current client bag names without changing reward types', async () => {
    const server = await startServer(config(), logger)
    try {
        const b = await browser(server)
        const metadata = await b.request('/api/admin/resource-categories')
        assert.equal(metadata.status, 200)
        assert.equal(metadata.data.types.find((row) => row.id === 9).name, '灵子')
        assert(metadata.data.itemCategories.some((row) => row.id === 'sub:3:33' && row.name === '道具 / 素材'))
        assert(metadata.data.itemCategories.some((row) => row.id === 'bag:4' && row.name === '料理'))
        const wood = await b.request('/api/admin/resources?type=3&category=sub%3A3%3A33&q=300000')
        assert.equal(wood.status, 200)
        assert.deepEqual(
            wood.data.items.map((row) => row.id),
            [300000],
        )
        assert.equal(wood.data.items[0].type, 3)
        assert.equal(wood.data.items[0].categoryName, '道具 / 素材')
        const gift = await b.request('/api/admin/resources?type=3&category=sub%3A3%3A31&q=300000')
        assert.deepEqual(
            gift.data.items.map((row) => row.id),
            [2300000],
        )
        assert.equal(gift.data.items[0].categoryName, '道具 / 收藏品')
        const food = await b.request('/api/admin/resources?type=3&category=bag%3A4')
        assert(food.data.items.length > 0)
        assert(food.data.items.every((row) => row.bagType === 4 && row.categoryName.startsWith('料理')))
        assert.equal((await b.request('/api/admin/resources?type=9&category=bag%3A3')).status, 400)
        assert.equal((await b.request('/api/admin/resources?type=3&category=not-a-category')).status, 400)
    } finally {
        await server.close()
    }
})

test('offline five-kind grants persist with audit, reopen and synchronize on protocol login', async () => {
    const database = path.join(artifacts, 'offline.sqlite'),
        options = config({ database })
    let server = await startServer(options, logger),
        client
    const id = account(server, 'offline-admin-player'),
        b = await browser(server)
    const before = server.store.load(id).state
    const hero = gmHeroRewards(server.game.tables, before)[0].itemid
    const pet = gmRosterCatalogue(server.game.tables).pets[0]
    const essence = server.game.tables.get('soulessence')[0].id
    try {
        for (const [type, item, count] of [
            [3, 300000, 2],
            [10, 2, 13],
            [1, hero, 1],
            [5, pet, 1],
            [9, essence, 1],
        ]) {
            const result = await b.execute(id, 'give', [type, item, count])
            assert.equal(result.status, 200, result.data.message)
            assert.equal(result.data.sync, 'next-login')
            assert.equal(result.data.persisted, true)
        }
        const saved = server.store.load(id).state
        assert.equal(saved.player.basic_info.gold, before.player.basic_info.gold + 13)
        assert(saved.player.heros_info.heros.some((row) => row.conf_id === hero))
        assert.equal(saved.pets.length, before.pets.length + 1)
        assert(saved.recordPets.includes(pet))
        assert(saved.petBoxes.some((box) => box.id === Math.floor(saved.pets.at(-1).box_id / 100)))
        assert.equal(
            saved.player.soulessence_infos.soulessences.length,
            before.player.soulessence_infos.soulessences.length + 1,
        )
        assert.equal((await b.request('/api/admin/operations')).data.total, 5)
        await server.close()
        server = await startServer(options, logger)
        assert.equal(server.store.load(id).state.player.basic_info.gold, saved.player.basic_info.gold)
        client = await connectObtClient(server)
        assert.equal(await client.login('offline-admin-player'), id)
        const names = new Set(client.trace.map((packet) => server.protocol.byId.get(packet.id)?.name))
        assert(names.has('CSProtoPetInfoSync'))
        const enterFrame = client.trace.find(
            (packet) => server.protocol.byId.get(packet.id)?.name === 'CSProtoEnterGame',
        )
        const entry = server.protocol.decode(server.protocol.byId.get(enterFrame.id).rsp, enterFrame.payload).data
        assert(entry.heros_info.heros.some((row) => row.conf_id === hero))
        assert.equal(entry.basic_info.gold, saved.player.basic_info.gold)
        assert(
            entry.sbag_infos.items.some(
                (row) =>
                    row.itemid === 300000 &&
                    row.itemnum === saved.player.sbag_infos.items.find((item) => item.itemid === 300000).itemnum,
            ),
        )
        assert(
            entry.soulessence_infos.soulessences.some(
                (row) => row.id === essence && row.guid === saved.player.soulessence_infos.soulessences.at(-1).guid,
            ),
        )
        const state = server.store.load(id).state
        assert(state.player.heros_info.heros.some((row) => row.conf_id === hero))
        assert(state.pets.some((row) => row.config_id === pet && row.guid === saved.pets.at(-1).guid))
        assert(
            state.player.soulessence_infos.soulessences.some(
                (row) => row.id === essence && row.guid === saved.player.soulessence_infos.soulessences.at(-1).guid,
            ),
        )
        const sync = client.trace
            .filter((packet) => server.protocol.byId.get(packet.id)?.name === 'CSProtoPetInfoSync')
            .map((packet) => server.protocol.decode(server.protocol.byId.get(packet.id).rsp, packet.payload))
        assert(sync.some((packet) => packet.pet_infos.pets.some((row) => row.guid === saved.pets.at(-1).guid)))
    } finally {
        await client?.close()
        await server.close()
    }
})

test('online HTTP GM delivers normal TCP sync and native GM remains functional; state conflict and deduplication', async () => {
    const server = await startServer(config({ strongEncryption: true }), logger)
    const client = await connectObtClient(server)
    try {
        const id = await client.login('online-admin-player'),
            b = await browser(server)
        const before = server.store.load(id).state.player.basic_info.gold
        assert.equal((await b.execute(id, 'gold', [10], false)).status, 409)
        const requestId = randomUUID()
        const replay = server.admin.gm.connection(id).replay
        const replayBefore = {
            high: replay.high,
            floor: replay.floor,
            last: replay.last,
            keys: [...replay.cache.keys()],
        }
        const result = await b.execute(id, 'gold', [10], true, requestId)
        assert.equal(result.status, 200, result.data.message)
        assert.equal(result.data.sync, 'enqueued')
        assert.deepEqual(
            { high: replay.high, floor: replay.floor, last: replay.last, keys: [...replay.cache.keys()] },
            replayBefore,
        )
        const frame = await client.wait(server.protocol.byName.get('CSProtoGMCommandsSync').id)
        assert.equal(frame.seq, 0)
        await client.barrier()
        assert.equal(server.store.load(id).state.player.basic_info.gold, before + 10)
        assert.equal((await b.execute(id, 'gold', [10], true, requestId)).data.repeated, true)
        assert.equal((await b.execute(id, 'gold', [11], true, requestId)).status, 409)
        const native = await client.call('GMCommand', { command: Buffer.from('gold 3').toString('base64') })
        assert.equal(native.frame.error, 0)
        assert.equal(server.store.load(id).state.player.basic_info.gold, before + 13)
        // Exercise a post-commit transport failure without touching the real socket.
        const deliver = server.admin.gm.deliver
        server.admin.gm.deliver = () => {
            throw Error('simulated transport failure')
        }
        const failedId = randomUUID(),
            saved = await b.execute(id, 'gold', [7], true, failedId)
        assert.equal(saved.data.persisted, true)
        assert.equal(saved.data.sync, 'failed')
        assert.equal((await b.execute(id, 'gold', [7], true, failedId)).data.repeated, true)
        assert.equal(server.store.load(id).state.player.basic_info.gold, before + 20)
        server.admin.gm.deliver = deliver
    } finally {
        await client.close()
        await server.close()
    }
})

test('capacity failure and audit failure roll back the grant while preserving pending state', async () => {
    const server = await startServer(config(), logger)
    try {
        const id = account(server),
            b = await browser(server),
            before = server.store.load(id).state
        const pet = gmRosterCatalogue(server.game.tables).pets[0]
        const full = await b.execute(id, 'give', [5, pet, 1000000])
        assert.equal(full.status, 400)
        assert.equal(full.data.persisted, false)
        assert.deepEqual(server.store.load(id).state, before)
        assert.equal((await b.execute(id, 'tp', [10045])).status, 409)
        // World points (type 21) are not in the panel catalogue and still need an online player.
        assert.equal((await b.execute(id, 'give', [21, 1, 1])).status, 409)
        server.store.transact(
            id,
            0,
            (state) => {
                state.player.basic_info.gold = 17
            },
            { defer: true },
        )
        server.store.db.exec(
            `CREATE TRIGGER fail_admin_audit BEFORE INSERT ON admin_operations WHEN NEW.status=200 BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`,
        )
        const failed = await b.execute(id, 'gold', [11])
        assert.equal(failed.status, 500)
        assert.equal(server.store.load(id).state.player.basic_info.gold, 17)
        assert(server.store.pending.has(id))
        server.store.db.exec('DROP TRIGGER fail_admin_audit')
        assert.equal((await b.execute(id, 'gold', [3])).status, 200)
        assert.equal(server.store.load(id).state.player.basic_info.gold, 20)
        assert(!server.store.pending.has(id))
    } finally {
        await server.close()
    }
})

test('GM disabled rejects both offline and online management operations', async () => {
    const server = await startServer(config({ gmEnabled: false }), logger)
    let client
    try {
        const b = await browser(server),
            id = account(server, 'disabled-admin-player')
        assert.equal((await b.execute(id, 'gold', [1])).status, 403)
        client = await connectObtClient(server)
        assert.equal(await client.login('disabled-admin-player'), id)
        assert.equal((await b.execute(id, 'gold', [1], true)).status, 403)
        assert.equal((await b.request('/api/admin/overview')).data.gmEnabled, false)
    } finally {
        await client?.close()
        await server.close()
    }
})
