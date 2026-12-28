import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-assets-'))
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'rewards.jsonl')
const [{ configuration }, { startServer }, { seedPlayer }, { connectObtClient }] = await Promise.all([
    import('../src/config.js'),
    import('../src/server.js'),
    import('../src/player.js'),
    import('./helpers/obt-tcp-client.js'),
])
const key = 'assets-test-only-admin-key-2026-12-02'
async function fixture(database = ':memory:') {
    const server = await startServer(
        {
            ...configuration(),
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            database,
            diagnosticsFile: '',
            adminEnabled: true,
            adminHost: '127.0.0.1',
            adminPort: 0,
            adminKey: key,
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const login = await fetch(origin + '/api/admin/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ key }),
    })
    const cookie = login.headers.get('set-cookie').split(';')[0],
        csrf = (await login.json()).csrf
    const request = async (route, body, headers = {}) => {
        const r = await fetch(origin + '/api/admin/' + route, {
            method: body ? 'POST' : 'GET',
            headers: {
                origin,
                cookie,
                'x-csrf-token': csrf,
                'content-type': 'application/json',
                connection: 'close',
                ...headers,
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        })
        return { status: r.status, data: await r.json() }
    }
    const id = server.store.login('asset-player', (id, open) =>
        seedPlayer(server.game.tables, id, open, { mode: 'normal' }),
    ).id
    const list = async (kind) => request(`players/${id}/assets?kind=${kind}`)
    const preview = async (operation) =>
        request(`players/${id}/asset-preview`, { version: (await list(operation.kind)).data.version, operation })
    return {
        server,
        id,
        request,
        list,
        preview,
        commit: (token, requestId = randomUUID()) =>
            request(`players/${id}/account-commit`, { token, requestId, confirmed: true }),
        grant: (type, config, count = 1) =>
            server.admin.gm.execute({
                playerId: id,
                command: 'give',
                args: [type, config, count].map(String),
                expectedOnline: false,
                requestId: randomUUID(),
            }),
    }
}

test('item instances edit independently, preserve expiry, protect stale previews, and round trip same-ID stacks', async () => {
    const f = await fixture()
    try {
        assert.equal(f.grant(3, 300000, 2).status, 200)
        f.server.store.transact(f.id, 0, (s) => {
            const row = {
                ...s.player.sbag_infos.items[0],
                guid: s.nextItemGuid,
                deadtime: f.server.game.clock() + 3600,
                itemnum: 4,
            }
            s.nextItemGuid = String(BigInt(s.nextItemGuid) + 1n)
            s.player.sbag_infos.items.push(row)
        })
        const list = await f.list('items')
        assert.equal(list.data.total, 2)
        assert.equal((await f.request(`players/${f.id}/assets?kind=items`, undefined, { cookie: '' })).status, 401)
        const operation = { kind: 'items', key: list.data.items[0].key, action: 'update', changes: { quantity: 7 } }
        const preview = await f.preview(operation)
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        assert(preview.data.rollbackBackup)
        const requestId = randomUUID()
        assert.equal((await f.commit(preview.data.token, requestId)).status, 200)
        assert.equal((await f.commit(preview.data.token, requestId)).data.repeated, true)
        const state = f.server.store.load(f.id).state
        assert.equal(state.player.sbag_infos.items[0].itemnum, 7)
        assert.equal(state.player.sbag_infos.items[1].itemnum, 4)
        const expiry = state.player.sbag_infos.items[1].deadtime
        const backup = (await f.request(`players/${f.id}/backup`)).data
        const restore = await f.request(`players/${f.id}/restore-preview`, {
            version: (await f.list('items')).data.version,
            backup,
        })
        assert.equal(restore.status, 200, JSON.stringify(restore.data))
        assert.equal((await f.commit(restore.data.token)).status, 200)
        assert.equal(f.server.store.load(f.id).state.player.sbag_infos.items[1].deadtime, expiry)
        assert.equal((await f.preview({ ...operation, changes: { guid: '123' } })).status, 400)
        assert.equal((await f.preview({ ...operation, changes: { quantity: -1 } })).status, 400)
        const stale = await f.preview(operation)
        f.server.store.transact(
            f.id,
            0,
            (s) => {
                s.player.basic_info.gold = 9
            },
            { defer: true },
        )
        assert.equal((await f.commit(stale.data.token)).status, 409)
        const remove = await f.preview({ kind: 'items', key: list.data.items[1].key, action: 'delete' })
        assert.equal((await f.commit(remove.data.token)).status, 200)
        assert.equal(f.server.store.load(f.id).state.player.sbag_infos.items.length, 1)
        f.server.store.transact(f.id, 0, (s) => {
            delete s.inventoryVersion
            s.player.sbag_infos.items.push({ ...s.player.sbag_infos.items[0], itemnum: 2, deadtime: expiry })
        })
        const legacy = await f.list('items')
        assert.deepEqual(
            legacy.data.items.map((r) => r.key),
            ['legacy:0', 'legacy:1'],
        )
        const fixed = await f.preview({ kind: 'items', key: 'legacy:1', action: 'update', changes: { quantity: 9 } })
        assert.equal(fixed.status, 200, JSON.stringify(fixed.data))
        assert.equal((await f.commit(fixed.data.token)).status, 200)
        const repaired = f.server.store.load(f.id).state.player.sbag_infos.items
        assert.equal(repaired[0].itemnum, 7)
        assert.equal(repaired[1].itemnum, 9)
        assert.notEqual(repaired[0].guid, repaired[1].guid)
    } finally {
        await f.server.close()
    }
})

test('owned pets edit exact appearance once and guard lock and live references; failed save rolls back', async () => {
    const f = await fixture()
    try {
        assert.equal(f.grant(5, 500023).status, 200)
        const guid = (await f.list('pets')).data.items[0].key
        assert.equal((await f.preview({ kind: 'pets', key: guid, action: 'delete' })).status, 409)
        const preview = await f.preview({
            kind: 'pets',
            key: guid,
            action: 'update',
            changes: {
                name: '小苗鸡',
                level: 2,
                experience: 1,
                locked: false,
                special: 5,
                favor: 2,
                favorExperience: 0,
            },
        })
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        const selected = f.server.admin.accounts.previews.get(preview.data.token).replacement.pets[0].colorful
        f.server.store.db.exec(
            "CREATE TRIGGER reject_asset BEFORE INSERT ON admin_operations BEGIN SELECT RAISE(ABORT,'failed'); END",
        )
        assert.equal((await f.commit(preview.data.token)).status, 500)
        assert.equal(f.server.store.load(f.id).state.pets[0].lv, 1)
        f.server.store.db.exec('DROP TRIGGER reject_asset')
        assert.equal((await f.commit(preview.data.token)).status, 200)
        const pet = f.server.store.load(f.id).state.pets[0]
        assert.equal(pet.guid, guid)
        assert.equal(pet.colorful, selected)
        assert.equal(pet.special, 5)
        assert.equal(pet.lv, 2)
        assert.equal(Buffer.from(pet.pet_name, 'base64').toString(), '小苗鸡')
        f.server.store.transact(f.id, 0, (s) => {
            s.pets[0].type = 2
        })
        assert.equal(
            (await f.preview({ kind: 'pets', key: guid, action: 'update', changes: { name: '临时奇波' } })).status,
            409,
        )
        f.server.store.transact(f.id, 0, (s) => {
            s.pets[0].type = 1
        })
        f.server.store.transact(f.id, 0, (s) => {
            s.home = { builds: [{ guid: 999, station_pet_guid: guid }] }
        })
        assert.equal((await f.preview({ kind: 'pets', key: guid, action: 'delete' })).status, 409)
        f.server.store.transact(f.id, 0, (s) => {
            delete s.home
        })
        f.server.store.transact(f.id, 0, (s) => {
            s.player.group_mgrs.find((m) => m.type === 6).groups = [
                {
                    id: 1,
                    heros: [],
                    pet_duel_group_info: f.server.protocol
                        .encode('cs.PetDuelGroupInfo', { pet_guids: [{ guid, id: guid, is_trial: false }] })
                        .toString('base64'),
                },
            ]
        })
        assert.equal((await f.preview({ kind: 'pets', key: guid, action: 'delete' })).status, 409)
        f.server.store.transact(f.id, 0, (s) => {
            s.player.group_mgrs.find((m) => m.type === 6).groups = []
        })
        const provenance = f.server.store.load(f.id).state.petProvenance
        const allocation = f.server.store.load(f.id).state.petGuidAllocation
        const remove = await f.preview({ kind: 'pets', key: guid, action: 'delete' })
        assert.equal(remove.status, 200, JSON.stringify(remove.data))
        assert.equal((await f.commit(remove.data.token)).status, 200)
        assert.equal(f.server.store.load(f.id).state.pets.length, 0)
        assert.deepEqual(f.server.store.load(f.id).state.petProvenance, provenance)
        assert.deepEqual(f.server.store.load(f.id).state.petGuidAllocation, allocation)
    } finally {
        await f.server.close()
    }
})

test('deep pet edits retain exact palette, genes, talents and skills across backup, reopen and TCP login', async () => {
    const database = path.join(dir, 'deep-pet.sqlite')
    let f = await fixture(database),
        client
    try {
        assert.equal(f.grant(5, 500023).status, 200)
        const before = structuredClone(f.server.store.load(f.id).state.pets[0]),
            key = before.guid,
            detail = (await f.request(`players/${f.id}/assets?kind=pets&key=${key}`)).data.item,
            gene = detail.fields
                .find((r) => r.key === 'gene8')
                .options.find((r) => r.enabled && r.id && !before.gene_infos.some((g) => g.gene_id === r.id)).id,
            talent = f.server.game.tables
                .get('home_talent')
                .find(
                    (r) =>
                        r.talentLevel === 2 &&
                        !before.talent_id
                            .slice(1)
                            .some(
                                (id) =>
                                    f.server.game.tables.get('home_talent').find((t) => t.talentId === id)
                                        .talentGroupId === r.talentGroupId,
                            ),
                ).talentId
        const preview = await f.preview({
            kind: 'pets',
            key,
            action: 'update',
            changes: { special: 5, colorful: 1007, gene8: gene, talent0: talent, potential1: 9, petSkill206: 2 },
        })
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        assert.equal(f.server.store.load(f.id).state.pets[0].colorful ?? 0, 0)
        const requestId = randomUUID()
        assert.equal((await f.commit(preview.data.token, requestId)).status, 200)
        assert.equal((await f.commit(preview.data.token, requestId)).data.repeated, true)
        const exported = (await f.request(`players/${f.id}/backup`)).data
        const verify = (pet) => {
            assert.equal(pet.colorful, 1007)
            assert.equal(pet.special, 5)
            assert.equal(pet.gene_infos.find((g) => g.pos === 8).gene_id, gene)
            assert.equal(pet.gene_state, 4)
            assert.equal(pet.talent_id[0], talent)
            assert.equal(pet.comprehension.find((r) => r.attr_id === 1).level, 9)
            assert.equal(pet.comprehension.find((r) => r.attr_id === 1).cur_exp, 0)
            assert.equal(
                pet.comprehension.find((r) => r.attr_id === 1).init_level,
                before.comprehension.find((r) => r.attr_id === 1).init_level,
            )
            assert.equal(pet.inherent_skills.find((s) => s.skill_slot === 206).skill_lv, 2)
            assert.equal(pet.guid, key)
        }
        verify(f.server.store.load(f.id).state.pets[0])
        const profile = (await f.request(`players/${f.id}/profile`)).data
        const restore = await f.request(`players/${f.id}/restore-preview`, {
            version: profile.version,
            backup: exported,
        })
        assert.equal(restore.status, 200, JSON.stringify(restore.data))
        assert.equal((await f.commit(restore.data.token)).status, 200)
        await f.server.close()
        f = await fixture(database)
        client = await connectObtClient(f.server)
        await client.login('asset-player')
        verify(f.server.store.load(f.id).state.pets[0])
        const sync = client.trace.find((p) => p.id === f.server.protocol.byName.get('CSProtoPetInfoSync').id)
        assert(sync)
        const body = f.server.protocol.decode(f.server.protocol.byId.get(sync.id).rsp, sync.payload)
        verify(body.pet_infos.pets.find((p) => p.guid === key))
    } finally {
        await client?.close()
        await f.server.close()
    }
})

test('invalid deep pet changes and pending mutation reject without partial data or audit writes', async () => {
    const f = await fixture()
    try {
        f.grant(5, 500023)
        const key = (await f.list('pets')).data.items[0].key,
            before = f.server.store.load(f.id).state,
            count = f.server.store.db.prepare('SELECT COUNT(*) AS n FROM admin_operations').get().n
        for (const changes of [
            { special: 4, colorful: 9999 },
            { colorful: 1001 },
            { gene1: 9999 },
            { gene2: before.pets[0].gene_infos[0].gene_id },
            { gene1: 0 },
            { talent1: before.pets[0].talent_id[0] },
            { petSkill206: 999 },
            { potential1: 99 },
        ]) {
            const p = await f.preview({ kind: 'pets', key, action: 'update', changes })
            assert.equal(p.status, 400, JSON.stringify(p.data))
            assert.deepEqual(f.server.store.load(f.id).state, before)
        }
        assert.equal(f.server.store.db.prepare('SELECT COUNT(*) AS n FROM admin_operations').get().n, count)
        f.server.store.transact(f.id, 0, (s) => {
            s.pets[0].mutation_info = { pos: 1 }
        })
        assert.equal(
            (
                await f.preview({
                    kind: 'pets',
                    key,
                    action: 'update',
                    changes: { gene8: before.pets[0].gene_infos[7].gene_id },
                })
            ).status,
            400,
        )
    } finally {
        await f.server.close()
    }
})

test('hero properties persist to login, protected heroes and equipment references reject deletion', async () => {
    const database = path.join(dir, 'actors.sqlite')
    let f = await fixture(database),
        client
    try {
        const main = f.server.store.load(f.id).state.player.heros_info.heros[0]
        assert.equal((await f.preview({ kind: 'heroes', key: main.guid, action: 'delete' })).status, 409)
        assert.equal(f.grant(1, 101003).status, 200)
        const hero = f.server.store.load(f.id).state.player.heros_info.heros.find((h) => h.conf_id === 101003)
        const preview = await f.preview({
            kind: 'heroes',
            key: hero.guid,
            action: 'update',
            changes: { level: 2, experience: 1, favor: 2, favorExperience: 1, skill0: 2 },
        })
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        assert.equal((await f.commit(preview.data.token)).status, 200)
        assert.equal(
            (await f.preview({ kind: 'heroes', key: hero.guid, action: 'update', changes: { skill0: 999 } })).status,
            400,
        )
        f.server.store.transact(f.id, 0, (s) => {
            s.player.heros_info.heros.find((h) => h.guid === hero.guid).wguid = 999
        })
        assert.equal((await f.preview({ kind: 'heroes', key: hero.guid, action: 'delete' })).status, 409)
        f.server.store.transact(f.id, 0, (s) => {
            s.player.heros_info.heros.find((h) => h.guid === hero.guid).wguid = 0
        })
        await f.server.close()
        f = await fixture(database)
        client = await connectObtClient(f.server)
        await client.login('asset-player')
        const saved = f.server.store.load(f.id).state.player.heros_info.heros.find((h) => h.guid === hero.guid)
        assert.equal(saved.hero_lv, 2)
        assert.equal(saved.favorability_lv, 2)
        assert.equal(saved.system_skill_levels[0], 2)
        const entry = client.trace.find((p) => p.id === f.server.protocol.byName.get('CSProtoEnterGame').id)
        const data = f.server.protocol.decode(f.server.protocol.byId.get(entry.id).rsp, entry.payload).data
        assert.equal(data.heros_info.heros.find((h) => h.guid === hero.guid).system_skill_levels[0], 2)
        const online = await f.preview({ kind: 'heroes', key: hero.guid, action: 'update', changes: { level: 3 } })
        assert.equal(online.status, 200, JSON.stringify(online.data))
        assert.equal((await f.commit(online.data.token)).data.sync, 'enqueued')
        assert.equal(
            f.server.store.load(f.id).state.player.heros_info.heros.find((h) => h.guid === hero.guid).hero_lv,
            3,
        )
        assert.equal((await f.preview({ kind: 'heroes', key: hero.guid, action: 'delete' })).status, 409)
        await client.close()
        client = null
        const remove = await f.preview({ kind: 'heroes', key: hero.guid, action: 'delete' })
        assert.equal(remove.status, 200, JSON.stringify(remove.data))
        assert.equal((await f.commit(remove.data.token)).status, 200)
        assert(!f.server.store.load(f.id).state.player.heros_info.heros.some((h) => h.guid === hero.guid))
    } finally {
        await client?.close()
        await f.server.close()
    }
})
