import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { syncCurrencyMirrors } from '../src/currency.js'

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-accounts-'))
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'rewards.jsonl')
const [{ configuration }, { startServer }, { seedPlayer }, { connectObtClient }] = await Promise.all([
    import('../src/config.js'),
    import('../src/server.js'),
    import('../src/player.js'),
    import('./helpers/obt-tcp-client.js'),
])
const key = 'test-only-account-backup-administrator-key'
async function fixture(database = ':memory:') {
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
            database,
            diagnosticsFile: '',
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const base = 'http://127.0.0.1:' + server.admin.server.address().port
    let cookie = '',
        csrf = ''
    const request = async (route, body, headers = {}) => {
        const response = await fetch(base + '/api/admin/' + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
                origin: base,
                cookie,
                'x-csrf-token': csrf,
                'content-type': 'application/json',
                connection: 'close',
                ...headers,
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json(), headers: response.headers }
    }
    const login = await request('login', { key })
    cookie = login.headers.get('set-cookie').split(';')[0]
    csrf = login.data.csrf
    const id = server.store.login('backup-test-player', (id, open) =>
        seedPlayer(server.game.tables, id, open, { mode: 'normal' }),
    ).id
    return {
        server,
        request,
        id,
        profile: async () => (await request(`players/${id}/profile`)).data,
        edit: async (changes) =>
            request(`players/${id}/edit-preview`, {
                version: (await request(`players/${id}/profile`)).data.version,
                changes,
            }),
        restore: async (backup) =>
            request(`players/${id}/restore-preview`, {
                version: (await request(`players/${id}/profile`)).data.version,
                backup,
            }),
        commit: (token, requestId = randomUUID()) =>
            request(`players/${id}/account-commit`, { token, requestId, confirmed: true }),
    }
}
const checksum = (backup) => {
    const { checksum: old, ...content } = backup
    return { ...content, checksum: createHash('sha256').update(JSON.stringify(content)).digest('hex') }
}

test('authenticated export includes pending online state, excludes login binding and does not write the database', async () => {
    const f = await fixture(),
        client = await connectObtClient(f.server)
    try {
        await client.login('backup-test-player')
        f.server.store.transact(
            f.id,
            0,
            (s) => {
                s.player.basic_info.gold = 123
                syncCurrencyMirrors(s.player)
            },
            { defer: true },
        )
        const before =
            f.server.store.db.totalChanges ?? f.server.store.db.prepare('SELECT total_changes() AS n').get().n
        const backup = await f.request(`players/${f.id}/backup`)
        assert.equal(backup.status, 200)
        assert.equal(backup.data.state.player.basic_info.gold, 123)
        assert.equal(backup.data.state.player.basic_info.account, undefined)
        assert(!JSON.stringify(backup.data).includes('backup-test-player'))
        assert.match(backup.headers.get('content-disposition'), /attachment; filename="lurukaps-player-/)
        assert.equal(f.server.store.db.prepare('SELECT total_changes() AS n').get().n, before)
        assert.equal((await f.edit({ gold: 1 })).status, 200)
        assert.equal((await f.restore(backup.data)).status, 409)
        for (const route of ['profile', 'backup'])
            assert.equal((await f.request(`players/${f.id}/${route}`, undefined, { cookie: '' })).status, 401)
        assert.equal(
            (await f.request(`players/${f.id}/edit-preview`, {}, { origin: 'http://invalid.test' })).status,
            403,
        )
        assert.equal((await f.request(`players/${f.id}/restore-preview`, {}, { 'x-csrf-token': 'wrong' })).status, 403)
    } finally {
        await client.close()
        await f.server.close()
    }
})

test('offline edit validates fields, detects stale pending previews, commits mirrors and deduplicates retries', async () => {
    const f = await fixture()
    try {
        const changes = { name: '测试旅人', sign: 'Hello', level: 2, experience: 10, gold: 77, diamond: 9 }
        const stale = await f.edit(changes)
        assert.equal(stale.status, 200, JSON.stringify(stale.data))
        f.server.store.transact(
            f.id,
            0,
            (s) => {
                s.player.basic_info.gold = 1
            },
            { defer: true },
        )
        assert.equal((await f.commit(stale.data.token)).status, 409)
        const preview = await f.edit(changes),
            requestId = randomUUID()
        const result = await f.commit(preview.data.token, requestId)
        assert.equal(result.status, 200, JSON.stringify(result.data))
        assert.equal(result.data.sync, 'next-login')
        assert.equal((await f.commit(preview.data.token, requestId)).data.repeated, true)
        assert.equal((await f.commit('different-token', requestId)).status, 409)
        const state = f.server.store.load(f.id).state
        assert.equal(Buffer.from(state.player.basic_info.name, 'base64').toString(), changes.name)
        assert.equal(state.player.basic_info.lv, 2)
        assert.equal(state.player.attr_infos.attrs.find((r) => r.attr_id === 2).attr_val, '77')
        assert.equal(state.player.attr_infos.attrs.find((r) => r.attr_id === 1).attr_val, '9')
        assert(!f.server.store.pending.has(f.id))
        assert.equal((await f.edit({ open_id: 'other' })).status, 400)
        assert.equal((await f.edit({ level: 0 })).status, 400)
        assert.equal((await f.edit({ gold: -1 })).status, 400)
        assert.equal((await f.edit({ experience: 0x7fffffff })).status, 400)
        assert.equal((await f.edit({ sign: 'x'.repeat(9000) })).status, 413)
        const expiry = await f.edit({ gold: 80 })
        f.server.admin.accounts.previews.get(expiry.data.token).expiresAt = 0
        assert.equal((await f.commit(expiry.data.token)).status, 409)
        const sessionPreview = await f.edit({ gold: 81 })
        assert.throws(
            () =>
                f.server.admin.accounts.commit(
                    f.id,
                    { token: sessionPreview.data.token, requestId: randomUUID(), confirmed: true },
                    'different-session',
                ),
            /预览已失效/,
        )
    } finally {
        await f.server.close()
    }
})

test('same-account backup round trip preserves instances across reopen and normal TCP login', async () => {
    const database = path.join(artifacts, 'roundtrip.sqlite')
    let f = await fixture(database),
        client
    try {
        for (const [type, id] of [
            [3, 300000],
            [5, f.server.game.tables.get('pet').find((r) => r.isUsable === 1)?.id ?? 500001],
            [9, f.server.game.tables.get('soulessence')[0].id],
        ]) {
            const grant = f.server.admin.gm.execute({
                playerId: f.id,
                expectedOnline: false,
                requestId: randomUUID(),
                command: 'give',
                args: [String(type), String(id), '1'],
            })
            assert.equal(grant.status, 200, grant.body.message)
        }
        const backup = (await f.request(`players/${f.id}/backup`)).data
        const original = structuredClone(f.server.store.load(f.id).state)
        for (const [type, id] of [
            [5, original.pets[0].config_id],
            [9, original.player.soulessence_infos.soulessences[0].id],
        ]) {
            const result = f.server.admin.gm.execute({
                playerId: f.id,
                expectedOnline: false,
                requestId: randomUUID(),
                command: 'give',
                args: [String(type), String(id), '1'],
            })
            assert.equal(result.status, 200, result.body.message)
        }
        const allocated = f.server.store.load(f.id).state
        const changed = await f.edit({ gold: 999 })
        assert.equal((await f.commit(changed.data.token)).status, 200)
        const preview = await f.restore(backup)
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        assert.equal(preview.data.rollbackBackup.state.player.basic_info.gold, 999)
        assert(
            preview.data.summary.some(
                ([label, value]) => label === '尤尼' && value === `999 → ${original.player.basic_info.gold}`,
            ),
        )
        const requestId = randomUUID(),
            restored = await f.commit(preview.data.token, requestId)
        assert.equal(restored.status, 200, JSON.stringify(restored.data))
        assert.equal((await f.commit(preview.data.token, requestId)).data.repeated, true)
        assert.equal(f.server.store.load(f.id).state.player.basic_info.account, original.player.basic_info.account)
        assert.deepEqual(f.server.store.load(f.id).state.pets, original.pets)
        assert.equal(f.server.store.load(f.id).state.petGuidAllocation.nextIndex, allocated.petGuidAllocation.nextIndex)
        assert.equal(f.server.store.load(f.id).state.nextEssenceGuid, allocated.nextEssenceGuid)
        assert.deepEqual(f.server.store.load(f.id).state.player.soulessence_infos, original.player.soulessence_infos)
        await f.server.close()
        f = await fixture(database)
        client = await connectObtClient(f.server)
        await client.login('backup-test-player')
        assert.equal(f.server.store.load(f.id).state.player.basic_info.gold, original.player.basic_info.gold)
        assert.equal(f.server.store.load(f.id).state.pets[0].guid, original.pets[0].guid)
        assert(client.trace.some((p) => p.id === f.server.protocol.byName.get('CSProtoPetInfoSync').id))
    } finally {
        await client?.close()
        await f.server.close()
    }
})

test('restore rejects damaged and foreign backups, shared state and commit failure without partial overwrites', async () => {
    const f = await fixture()
    try {
        const backup = (await f.request(`players/${f.id}/backup`)).data
        const damaged = structuredClone(backup)
        damaged.state.player.basic_info.gold++
        assert.equal((await f.restore(damaged)).status, 400)
        assert.equal((await f.restore(checksum({ ...backup, playerId: 999 }))).status, 400)
        assert.equal((await f.restore(checksum({ ...backup, accountBinding: 'wrong' }))).status, 400)
        assert.equal((await f.restore(checksum({ ...backup, state: null }))).status, 400)
        const badItems = structuredClone(backup)
        badItems.state.player.sbag_infos.items = [null]
        assert.equal((await f.restore(checksum(badItems))).status, 400)
        const wrongOwner = structuredClone(backup)
        wrongOwner.state.player.heros_info.heros[0].guid = '72057594037927938'
        assert.equal((await f.restore(checksum(wrongOwner))).status, 400)
        wrongOwner.state.player.heros_info.heros[0].guid = 'invalid'
        assert.equal((await f.restore(checksum(wrongOwner))).status, 400)
        const duplicate = structuredClone(backup)
        duplicate.state.player.heros_info.heros.push(structuredClone(duplicate.state.player.heros_info.heros[0]))
        assert.equal((await f.restore(checksum(duplicate))).status, 400)
        const sourceChanged = checksum({ ...backup, source: { clientVersion: 'different', tables: 'different' } })
        const compatible = await f.restore(sourceChanged)
        assert.equal(compatible.status, 200, JSON.stringify(compatible.data))
        assert.equal(compatible.data.warnings.length, 1)
        const roomFor = f.server.game.teamV2.roomFor
        f.server.game.teamV2.roomFor = () => ({ id: 1 })
        assert.equal((await f.restore(backup)).status, 409)
        f.server.game.teamV2.roomFor = roomFor
        f.server.store.transact(
            f.id,
            0,
            (s) => {
                s.player.basic_info.gold = 20
            },
            { defer: true },
        )
        const preview = await f.restore(backup)
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        f.server.store.db.exec(
            "CREATE TRIGGER fail_account_audit BEFORE INSERT ON admin_operations BEGIN SELECT RAISE(ABORT,'test failure'); END",
        )
        assert.equal((await f.commit(preview.data.token)).status, 500)
        assert.equal(f.server.store.load(f.id).state.player.basic_info.gold, 20)
        assert(f.server.store.pending.has(f.id))
        f.server.store.db.exec('DROP TRIGGER fail_account_audit')
        assert.equal((await f.commit(preview.data.token)).status, 200)
        assert.equal(f.server.store.load(f.id).state.player.basic_info.gold, backup.state.player.basic_info.gold)
        const client = await connectObtClient(f.server)
        try {
            await client.login('backup-test-player')
            assert.equal((await f.commit(compatible.data.token)).status, 409)
        } finally {
            await client.close()
        }
    } finally {
        await f.server.close()
    }
})
