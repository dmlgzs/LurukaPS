import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

async function fixture() {
    const key = 'online-edit-test-only-administrator-key'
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
    const id = server.store.login('online-edit-player', (id, open) =>
        seedPlayer(server.game.tables, id, open, { mode: 'normal' }),
    ).id
    const origin = 'http://127.0.0.1:' + server.admin.server.address().port
    const login = await fetch(origin + '/api/admin/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ key }),
    })
    const cookie = login.headers.get('set-cookie').split(';')[0],
        csrf = (await login.json()).csrf
    const request = async (route, body) => {
        const response = await fetch(origin + '/api/admin/' + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { origin, cookie, 'x-csrf-token': csrf, 'content-type': 'application/json', connection: 'close' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json() }
    }
    const player = (route, body) => request(`players/${id}/${route}`, body)
    const grant = (type, config, count = 1) => {
        const result = server.admin.gm.execute({
            playerId: id,
            expectedOnline: false,
            command: 'give',
            args: [type, config, count].map(String),
            requestId: randomUUID(),
        })
        assert.equal(result.status, 200, JSON.stringify(result.body))
    }
    const client = await connectObtClient(server)
    return {
        server,
        id,
        client,
        player,
        grant,
        state: () => server.store.load(id).state,
        edit: (fn) => server.store.transact(id, 0, fn, { defer: true }),
        profilePreview: async (changes) =>
            player('edit-preview', { version: (await player('profile')).data.version, changes }),
        assetPreview: async (operation) =>
            player('asset-preview', {
                version: (await player(`assets?kind=${operation.kind}&key=${operation.key}`)).data.version,
                operation,
            }),
        commit: (token, requestId = randomUUID()) => player('account-commit', { token, confirmed: true, requestId }),
        frames: (start, name) =>
            client.trace
                .slice(start)
                .filter((packet) => packet.id === server.protocol.byName.get(name).id)
                .map((packet) => server.protocol.decode(server.protocol.byId.get(packet.id).rsp, packet.payload)),
        close: async () => {
            await client.close()
            await server.close()
        },
    }
}

test('online profile editing merges current state, commits audit atomically and distinguishes delivery from persistence', async () => {
    const f = await fixture()
    try {
        await f.client.login('online-edit-player')
        const profile = (await f.player('profile')).data
        f.edit((state) => {
            state.world.pos.x += 17
        })
        const preview = await f.player('edit-preview', {
            version: profile.version,
            changes: { name: '在线面板', sign: '在线签名', level: 20, experience: 0, gold: 1234, diamond: 321 },
        })
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        assert.equal(preview.data.online, true)
        assert(preview.data.rollbackBackup)
        f.edit((state) => {
            state.world.pos.y += 23
            state.adminConcurrentProgress = { retained: true }
        })
        const before = structuredClone(f.state()),
            start = f.client.trace.length,
            requestId = randomUUID()
        const packet = f.server.game.packet
        f.server.game.packet = function (name, value, ...args) {
            if (name === 'CSProtoSyncPlayerData' && value?.basic_info?.gold === 1234) throw Error('online-edit-codec')
            return packet.call(this, name, value, ...args)
        }
        try {
            assert.equal((await f.commit(preview.data.token, requestId)).status, 500)
            assert.deepEqual(f.state(), before)
            assert.equal(f.server.admin.gm.find.get(requestId), undefined)
        } finally {
            f.server.game.packet = packet
        }
        f.server.store.db.exec(
            "CREATE TEMP TRIGGER admin_edit_abort BEFORE INSERT ON admin_operations BEGIN SELECT RAISE(ABORT,'online-edit-audit'); END",
        )
        assert.equal((await f.commit(preview.data.token, requestId)).status, 500)
        assert.deepEqual(f.state(), before)
        assert.equal(f.server.admin.gm.find.get(requestId), undefined)
        f.server.store.db.exec('DROP TRIGGER admin_edit_abort')
        const committed = await f.commit(preview.data.token, requestId)
        assert.equal(committed.status, 200, JSON.stringify(committed.data))
        assert.equal(committed.data.sync, 'enqueued')
        assert.equal(committed.data.mode, 'online')
        await f.client.barrier()
        const wire = f.frames(start, 'CSProtoSyncPlayerData').find((packet) => packet.basic_info?.gold === 1234)
        assert(wire)
        assert.equal(Buffer.from(wire.basic_info.name, 'base64').toString(), '在线面板')
        assert.equal(wire.basic_info.lv, 20)
        assert.equal(wire.basic_info.diamond, 321)
        assert.equal(f.state().player.attr_infos.attrs.find((row) => row.attr_id === 2).attr_val, '1234')
        assert.deepEqual(f.state().world.pos, before.world.pos)
        assert.deepEqual(f.state().adminConcurrentProgress, before.adminConcurrentProgress)
        const stateAfter = structuredClone(f.state())
        assert.equal((await f.commit(preview.data.token, requestId)).data.repeated, true)
        assert.deepEqual(f.state(), stateAfter)

        const stale = await f.profilePreview({ gold: 2000 })
        f.edit((state) => {
            state.player.basic_info.gold++
        })
        assert.equal((await f.commit(stale.data.token)).status, 409)
        const failure = await f.profilePreview({ sign: '同步失败仍保存' })
        const deliver = f.server.admin.gm.deliver
        f.server.admin.gm.deliver = () => false
        const failedId = randomUUID()
        try {
            const saved = await f.commit(failure.data.token, failedId)
            assert.equal(saved.status, 200)
            assert.equal(saved.data.persisted, true)
            assert.equal(saved.data.sync, 'failed')
            assert.equal((await f.commit(failure.data.token, failedId)).data.repeated, true)
            assert.equal(Buffer.from(f.state().player.basic_info.sign, 'base64').toString(), '同步失败仍保存')
        } finally {
            f.server.admin.gm.deliver = deliver
        }
        assert.equal((await f.player('task-preview', {})).status, 409)
        assert.equal((await f.player('restore-preview', {})).status, 409)

        const disconnect = await f.profilePreview({ sign: '旧连接预览' })
        await f.client.close()
        assert.equal((await f.commit(disconnect.data.token)).status, 409)
    } finally {
        await f.close()
    }
})

test('online quantity correction publishes current item instances and rejects a changed target without replacing other progress', async () => {
    const f = await fixture()
    try {
        f.grant(3, 300000, 3)
        f.server.store.transact(f.id, 0, (state) => {
            const original = state.player.sbag_infos.items.find((row) => row.itemid === 300000)
            state.player.sbag_infos.items.push({
                ...original,
                guid: state.nextItemGuid,
                itemnum: 4,
                deadtime: f.server.game.clock() + 3600,
            })
            state.nextItemGuid = String(BigInt(state.nextItemGuid) + 1n)
        })
        await f.client.login('online-edit-player')
        const items = f.state().player.sbag_infos.items.filter((row) => row.itemid === 300000)
        const operation = { kind: 'items', key: items[0].guid, action: 'update', changes: { quantity: 9 } }
        const preview = await f.assetPreview(operation)
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        f.edit((state) => {
            state.world.pos.x += 31
            state.player.basic_info.gold += 100
        })
        const before = structuredClone(f.state()),
            start = f.client.trace.length
        const saved = await f.commit(preview.data.token)
        assert.equal(saved.status, 200, JSON.stringify(saved.data))
        await f.client.barrier()
        const wire = f.frames(start, 'CSProtoSyncPlayerData').flatMap((packet) => packet.sbag_infos?.items ?? [])
        assert.equal(wire.find((row) => row.guid === operation.key).itemnum, 9)
        const state = f.state()
        assert.equal(state.player.sbag_infos.items.find((row) => row.guid === items[1].guid).itemnum, 4)
        assert.equal(
            state.player.sbag_infos.items.find((row) => row.guid === items[1].guid).deadtime,
            items[1].deadtime,
        )
        assert.equal(state.player.basic_info.gold, before.player.basic_info.gold)
        assert.deepEqual(state.world.pos, before.world.pos)
        assert.deepEqual(state.resourceSpendingProgress, before.resourceSpendingProgress)
        const stale = await f.assetPreview({ ...operation, changes: { quantity: 8 } })
        f.edit((state) => {
            state.player.sbag_infos.items.find((row) => row.guid === operation.key).itemnum--
        })
        assert.equal((await f.commit(stale.data.token)).status, 409)
        assert.equal((await f.assetPreview({ ...operation, action: 'delete', changes: undefined })).status, 409)
    } finally {
        await f.close()
    }
})

test('online actor edits publish profiles and derived attributes, retain preview palettes, and recheck live restrictions', async () => {
    const f = await fixture()
    try {
        f.grant(1, 101003)
        f.grant(5, 500023)
        f.server.store.transact(f.id, 0, (state) => {
            state.player.basic_info.lv = 30
        })
        await f.client.login('online-edit-player')
        const hero = f.state().player.heros_info.heros.find((row) => row.conf_id === 101003)
        const heroPreview = await f.assetPreview({
            kind: 'heroes',
            key: hero.guid,
            action: 'update',
            changes: { level: 2, experience: 1, favor: 2, favorExperience: 1, skill0: 2 },
        })
        assert.equal(heroPreview.status, 200, JSON.stringify(heroPreview.data))
        let start = f.client.trace.length
        assert.equal((await f.commit(heroPreview.data.token)).status, 200)
        await f.client.barrier()
        const heroes = f.frames(start, 'CSProtoSyncPlayerData').flatMap((packet) => packet.heros_info?.heros ?? [])
        assert.equal(heroes.find((row) => row.guid === hero.guid).system_skill_levels[0], 2)
        assert(
            f
                .frames(start, 'CSProtoHeroAttrInfoSync')
                .some((packet) => packet.heros.some((row) => row.hero_guid === hero.guid)),
        )

        const pet = f.state().pets[0],
            detail = (await f.player(`assets?kind=pets&key=${pet.guid}`)).data.item
        const gene = detail.fields
            .find((field) => field.key === 'gene1')
            .options.find(
                (option) =>
                    option.enabled &&
                    option.id &&
                    !pet.gene_infos.some((row) => row.gene_id === option.id) &&
                    f.server.game.tables.find('pet_dna', option.id)?.nestCoopTag !== 1,
            ).id
        const changes = {
            level: 2,
            favor: 2,
            name: '在线奇波',
            locked: false,
            special: 5,
            gene1: gene,
            potential1: 9,
            petSkill206: 2,
        }
        const preview = await f.assetPreview({ kind: 'pets', key: pet.guid, action: 'update', changes })
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        const expectedPalette = Number(
            preview.data.summary.find(([label]) => label === '保存配色')[1].match(/星彩 (\d+)/)[1],
        )
        start = f.client.trace.length
        assert.equal((await f.commit(preview.data.token)).status, 200)
        await f.client.barrier()
        const wire = f
            .frames(start, 'CSProtoPetInfoSync')
            .flatMap((packet) => packet.pet_infos?.pets ?? [])
            .find((row) => row.guid === pet.guid)
        assert(wire)
        assert.equal(wire.colorful, expectedPalette)
        assert.equal(wire.special, 5)
        assert.equal(wire.gene_infos.find((row) => row.pos === 1).gene_id, gene)
        assert.equal(wire.comprehension.find((row) => row.attr_id === 1).level, 9)
        assert.equal(wire.inherent_skills.find((row) => row.skill_slot === 206).skill_lv, 2)
        assert(
            f
                .frames(start, 'CSProtoHeroAttrInfoSync')
                .some((packet) => packet.heros.some((row) => row.hero_guid === pet.guid)),
        )

        const restricted = await f.assetPreview({
            kind: 'pets',
            key: pet.guid,
            action: 'update',
            changes: { level: 3 },
        })
        assert.equal(restricted.status, 200)
        f.edit((state) => {
            state.world.mount = pet.guid
            state.world.status = 1
        })
        assert.equal((await f.commit(restricted.data.token)).status, 409)
        assert.equal(f.state().pets[0].lv, 2)
        const fields = (await f.player(`assets?kind=pets&key=${pet.guid}`)).data.item.fields
        assert(fields.find((row) => row.key === 'level').onlineReason)
        assert.equal(fields.find((row) => row.key === 'name').onlineReason, '')
        const rename = await f.assetPreview({
            kind: 'pets',
            key: pet.guid,
            action: 'update',
            changes: { name: '骑乘中改名' },
        })
        assert.equal(rename.status, 200)
        assert.equal((await f.commit(rename.data.token)).status, 200)
    } finally {
        await f.close()
    }
})

test('soul edits stay within table limits offline and online, sync one instance and refresh only its wearer', async () => {
    const f = await fixture()
    try {
        f.grant(9, 10001, 2)
        f.grant(1, 101003)
        const souls = () => f.state().player.soulessence_infos.soulessences.filter((row) => row.id === 10001)
        const [worn, spare] = souls().map((row) => String(row.guid))
        const soul = (key) => souls().find((row) => String(row.guid) === key)
        const update = (key, changes) => f.assetPreview({ kind: 'souls', key, action: 'update', changes })
        const save = async (key, changes) => {
            const preview = await update(key, changes)
            assert.equal(preview.status, 200, JSON.stringify(preview.data))
            const saved = await f.commit(preview.data.token)
            assert.equal(saved.status, 200, JSON.stringify(saved.data))
            return { preview: preview.data, saved: saved.data }
        }
        const heroId = f.state().player.heros_info.heros.find((row) => row.conf_id === 101003).guid
        f.server.store.transact(f.id, 0, (state) => {
            state.player.basic_info.lv = 20
            // Granted souls of this rarity start locked.
            for (const row of state.player.soulessence_infos.soulessences) row.lock = false
            const hero = state.player.heros_info.heros.find((row) => row.guid === heroId)
            const item = state.player.soulessence_infos.soulessences.find((row) => String(row.guid) === worn)
            hero.wguid = item.guid
            item.wear_hero = hero.guid
            item.exp = 5
        })

        // Player level 20 has passed the level 30 band, so level 50 is reachable.
        const listed = (await f.player('assets?kind=souls')).data
        assert.match(listed.items.find((row) => row.key === worn).detail, /Lv\.1 · 1 星 · 未锁定 · .+ 装备中/)
        const item = (await f.player(`assets?kind=souls&key=${worn}`)).data.item
        assert.deepEqual(
            item.fields.map(({ key, min, max }) => [key, min, max]),
            [
                ['level', 1, 50],
                ['star', 1, 5],
                ['locked', undefined, undefined],
            ],
        )
        for (const changes of [{ level: 51 }, { level: 0 }, { star: 6 }, { star: 0 }, { locked: 1 }, { rank: 2 }])
            assert.equal((await update(worn, changes)).status, 400, JSON.stringify(changes))
        assert.equal((await f.assetPreview({ kind: 'souls', key: spare, action: 'delete' })).status, 409)

        const gold = f.state().player.basic_info.gold
        await save(worn, { star: 2 })
        assert.deepEqual([soul(worn).lv, soul(worn).exp, soul(worn).advance], [1, 5, 2])
        const { preview } = await save(worn, { level: 30, locked: true })
        assert.deepEqual(preview.summary.slice(2), [
            ['等级', '1 → 30'],
            ['锁定', '否 → 是'],
        ])
        assert.deepEqual([soul(worn).lv, soul(worn).exp, soul(worn).advance, soul(worn).lock], [30, 0, 2, true])
        assert.deepEqual([soul(spare).lv, soul(spare).advance, !!soul(spare).lock], [1, 1, false])

        await f.client.login('online-edit-player')
        const synced = (start) =>
            f.frames(start, 'CSProtoSyncPlayerData').flatMap((packet) => packet.soulessence_infos?.soulessences ?? [])
        const refreshed = (start) =>
            f.frames(start, 'CSProtoHeroAttrInfoSync').flatMap((packet) => packet.heros.map((row) => row.hero_guid))
        let start = f.client.trace.length
        assert.equal((await save(worn, { level: 50, star: 5 })).saved.sync, 'enqueued')
        await f.client.barrier()
        assert.deepEqual(
            synced(start).map((row) => [String(row.guid), row.lv, row.advance, row.lock]),
            [[worn, 50, 5, true]],
        )
        assert.deepEqual([...new Set(refreshed(start))], [heroId])

        start = f.client.trace.length
        await save(spare, { level: 2, locked: true })
        await f.client.barrier()
        assert.deepEqual(
            synced(start).map((row) => [String(row.guid), row.lv, row.lock]),
            [[spare, 2, true]],
        )
        assert.deepEqual(refreshed(start), [])
        assert.equal(f.state().player.basic_info.gold, gold)

        // A row changed after the preview must not be overwritten.
        const stale = await update(spare, { level: 3 })
        assert.equal(stale.status, 200)
        f.edit((state) => {
            state.player.soulessence_infos.soulessences.find((row) => String(row.guid) === spare).lv = 4
        })
        assert.equal((await f.commit(stale.data.token)).status, 409)
        assert.equal(soul(spare).lv, 4)
    } finally {
        await f.close()
    }
})

test('equipment edits stay within table limits offline and online, sync one instance and refresh only its wearer', async () => {
    const f = await fixture()
    try {
        const { tables } = f.server.game
        const config = tables.get('accessory').find((row) => row.rarity === 4),
            recipe = tables.get('accessory_customed').find((row) => row.accessoryId === config.id)
        const maximum = Math.max(
            ...tables
                .get('accessory_level')
                .filter((row) => row.accessoryId === config.id)
                .map((row) => row.level),
        )
        f.grant(33, recipe.id, 2)
        f.grant(1, 101003)
        const heroId = f.state().player.heros_info.heros.find((row) => row.conf_id === 101003).guid
        const [worn, spare] = f.state().ornaments.map((row) => String(row.guid))
        const item = (key) => f.state().ornaments.find((row) => String(row.guid) === key)
        f.server.store.transact(f.id, 0, (state) => {
            const hero = state.player.heros_info.heros.find((row) => row.guid === heroId)
            const [first, second] = state.ornaments
            hero.oguid = [0, 0, 0, 0, 0]
            hero.oguid[config.type - 1] = first.guid
            first.wear_hero = hero.guid
            first.quality = second.quality = 1
        })
        const update = (key, changes) => f.assetPreview({ kind: 'ornaments', key, action: 'update', changes })
        const save = async (key, changes) => {
            const preview = await update(key, changes)
            assert.equal(preview.status, 200, JSON.stringify(preview.data))
            const saved = await f.commit(preview.data.token)
            assert.equal(saved.status, 200, JSON.stringify(saved.data))
            return { preview: preview.data, saved: saved.data }
        }
        const listed = (await f.player('assets?kind=ornaments')).data
        assert.match(listed.items.find((row) => row.key === worn).detail, /^Lv\.0 · 新手 · 0 星 · 未锁定 · .+ 装备中$/)
        const detail = (await f.player(`assets?kind=ornaments&key=${worn}`)).data.item
        assert.deepEqual(
            detail.fields.map(({ key, min, max, options }) => [key, min, max, options?.map((row) => row.id)]),
            [
                ['level', 0, maximum, undefined],
                ['quality', undefined, undefined, [1, 2, 3, 4, 5]],
                ['star', 0, 6, undefined],
                ['locked', undefined, undefined, undefined],
            ],
        )
        for (const changes of [
            { level: maximum + 1 },
            { level: -1 },
            { quality: 6 },
            { quality: 0 },
            { star: 7 },
            { id: 1 },
        ])
            assert.equal((await update(worn, changes)).status, 400, JSON.stringify(changes))
        assert.equal((await f.assetPreview({ kind: 'ornaments', key: spare, action: 'delete' })).status, 409)

        const { preview } = await save(worn, { level: 5, quality: 3, star: 1 })
        assert.deepEqual(preview.summary.slice(2), [
            ['等级', '0 → 5'],
            ['品质', '新手 → 精良'],
            ['星级', '0 → 1'],
        ])
        assert.deepEqual([item(worn).lv, item(worn).quality, item(worn).grade], [5, 3, 1])
        assert.deepEqual([item(spare).lv, item(spare).quality, item(spare).grade], [0, 1, 0])

        await f.client.login('online-edit-player')
        const synced = (start) =>
            f
                .frames(start, 'CSProtoUpdateOrnament')
                .map((packet) =>
                    packet.ornaments.map((row) => [String(row.guid), row.lv, row.quality, row.grade, row.lock]),
                )
        const refreshed = (start) =>
            f.frames(start, 'CSProtoHeroAttrInfoSync').flatMap((packet) => packet.heros.map((row) => row.hero_guid))
        let start = f.client.trace.length
        const saved = await save(worn, { level: maximum, quality: 5, star: 6 })
        assert.equal(saved.saved.sync, 'enqueued')
        await f.client.barrier()
        assert.deepEqual(synced(start), [[[worn, maximum, 5, 6, false]]])
        assert.deepEqual([...new Set(refreshed(start))], [heroId])

        start = f.client.trace.length
        await save(spare, { level: 1, locked: true })
        await f.client.barrier()
        assert.deepEqual(synced(start), [[[spare, 1, 1, 0, true]]])
        assert.deepEqual(refreshed(start), [])

        // A row changed after the preview must not be overwritten.
        const stale = await update(spare, { level: 2 })
        f.edit((state) => {
            state.ornaments.find((row) => String(row.guid) === spare).lv = 3
        })
        assert.equal((await f.commit(stale.data.token)).status, 409)
        assert.equal(item(spare).lv, 3)
    } finally {
        await f.close()
    }
})

test('hero breakthrough and tuning edits keep level and skill requirements and reach the online client', async () => {
    const f = await fixture()
    try {
        f.grant(1, 101003)
        const hero = () => f.state().player.heros_info.heros.find((row) => row.conf_id === 101003)
        const key = hero().guid
        f.server.store.transact(f.id, 0, (state) => {
            state.player.basic_info.lv = 80
            const row = state.player.heros_info.heros.find((row) => row.guid === key)
            row.hero_lv = 60
            row.rune_ids = [7, 3, 0, 0, 0]
        })
        const update = (changes) => f.assetPreview({ kind: 'heroes', key, action: 'update', changes })
        const save = async (changes) => {
            const preview = await update(changes)
            assert.equal(preview.status, 200, JSON.stringify(preview.data))
            const saved = await f.commit(preview.data.token)
            assert.equal(saved.status, 200, JSON.stringify(saved.data))
            return { preview: preview.data, saved: saved.data }
        }
        const { fields } = (await f.player(`assets?kind=heroes&key=${key}`)).data.item
        assert.deepEqual(
            fields.filter((row) => ['rank', 'grade'].includes(row.key)).map((row) => [row.key, row.min, row.max]),
            [
                ['rank', 1, 12],
                ['grade', 0, 6],
            ],
        )
        for (const changes of [{ rank: 0 }, { rank: 13 }, { grade: 7 }, { grade: -1 }])
            assert.equal((await update(changes)).status, 400, JSON.stringify(changes))
        const early = await update({ rank: 6 })
        assert.deepEqual([early.status, early.data.message], [400, '突破 6 阶需要角色达到 70 级'])

        // Repeating the current stage keeps its gifts; another stage starts without any.
        await save({ rank: hero().hero_rank, grade: 1 })
        assert.deepEqual([hero().hero_grade, hero().rune_ids], [1, [7, 3, 0, 0, 0]])
        const { preview } = await save({ rank: 6, level: 70 })
        assert.deepEqual(preview.summary.slice(2), [
            ['等级', '60 → 70'],
            ['突破阶数', '1 → 6'],
        ])
        assert.deepEqual([hero().hero_rank, hero().hero_lv, hero().rune_ids], [6, 70, [0, 0, 0, 0, 0]])
        assert.equal((await update({ level: 60 })).status, 400, 'the reached stage keeps its level requirement')

        await f.client.login('online-edit-player')
        const start = f.client.trace.length
        assert.equal((await save({ rank: 5, grade: 6 })).saved.sync, 'enqueued')
        await f.client.barrier()
        const synced = f
            .frames(start, 'CSProtoSyncPlayerData')
            .flatMap((packet) => packet.heros_info?.heros ?? [])
            .find((row) => row.guid === key)
        assert.deepEqual([synced.hero_rank, synced.hero_grade, synced.rune_ids], [5, 6, [0, 0, 0, 0, 0]])
        assert(
            f
                .frames(start, 'CSProtoHeroAttrInfoSync')
                .some((packet) => packet.heros.some((row) => row.hero_guid === key)),
        )
    } finally {
        await f.close()
    }
})

test('stamina edits include recovery, restart it below the cap and reach the online client', async () => {
    const f = await fixture()
    try {
        const { game } = f.server,
            { clock } = game
        let now = clock()
        game.clock = () => now
        const attribute = (id) => Number(f.state().player.attr_infos.attrs.find((row) => row.attr_id === id)?.attr_val)
        const profile = async () => (await f.player('profile')).data
        const save = async (changes) => {
            const preview = await f.profilePreview(changes)
            assert.equal(preview.status, 200, JSON.stringify(preview.data))
            return (await f.commit(preview.data.token)).data
        }
        // The balance appears with the first login; other fields stay editable before it.
        assert.equal((await profile()).staminaCap, null)
        assert.equal((await f.profilePreview({ stamina: 1 })).status, 409)
        await save({ gold: 5 })
        f.edit((state) => {
            state.player.attr_infos.attrs.push({ attr_id: 3, attr_val: '20' })
        })
        const { staminaCap: cap } = await profile(),
            interval = Number(game.tables.get('game').find((row) => row.title === 'STAMINA_TIME').value)
        for (const stamina of [-1, 1.5, 0x80000000])
            assert.equal((await f.profilePreview({ stamina })).status, 400, String(stamina))

        // Above the cap nothing recovers; below it recovery starts at the edit.
        await save({ stamina: cap + 50 })
        now += interval * 3
        assert.equal((await profile()).values.stamina, cap + 50)
        await save({ stamina: 10 })
        assert.deepEqual([attribute(3), attribute(200030)], [10, now])
        now += interval * 2 + 5
        assert.equal((await profile()).values.stamina, 12)
        assert.equal(attribute(3), 10, 'reading the profile writes nothing')

        await f.client.login('online-edit-player')
        assert.equal((await profile()).values.stamina, 12)
        // Recovery between preview and commit does not block editing another field.
        const other = await f.profilePreview({ gold: 77 })
        now += interval
        assert.equal((await f.commit(other.data.token)).status, 200)
        const start = f.client.trace.length
        assert.equal((await save({ stamina: 5 })).sync, 'enqueued')
        await f.client.barrier()
        const synced = f.frames(start, 'CSProtoSyncPlayerData').flatMap((packet) => packet.attr_infos?.attrs ?? [])
        assert.equal(Number(synced.findLast((row) => row.attr_id === 3).attr_val), 5)
        assert.equal(attribute(3), 5)
        now += interval
        assert.equal((await profile()).values.stamina, 6)
    } finally {
        await f.close()
    }
})
