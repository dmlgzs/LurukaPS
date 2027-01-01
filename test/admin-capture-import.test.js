import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { grantRewards } from '../src/rewards.js'
import { parsePetGuid } from '../src/pet-guid.js'
import { restoreCapturedRelease } from '../src/capture-pets.js'
import { releaseFields } from '../src/release-ledger.js'
import { guideGroupComplete } from '../src/guide-progress.js'
import { ErrorCode } from '../src/error-codes.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'
import { officialCapture } from './helpers/official-capture.js'

const key = 'admin-capture-test-only-administrator-key'
async function fixture(t, { trained = false } = {}) {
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
    const { store } = server,
        { tables } = server.game,
        origin = 'http://127.0.0.1:' + server.admin.server.address().port,
        headers = { origin, 'content-type': 'application/json', connection: 'close' }
    const login = await fetch(origin + '/api/admin/login', { method: 'POST', headers, body: JSON.stringify({ key }) })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    headers['x-csrf-token'] = (await login.json()).csrf
    const request = async (route, body) => {
        const response = await fetch(origin + '/api/admin/' + route, {
            headers,
            ...(body && { method: 'POST', body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json() }
    }
    const play = async (openId) => {
        const client = await connectObtClient(server)
        clients.push(client)
        assert(await client.login(openId))
        return client
    }
    // A player with something in every list that has identities of its own.
    const { id: from } = store.login('official', (id, open) => seedPlayer(tables, id, open, { mode: 'normal' }))
    store.transact(from, 0, (state) => {
        state.player.basic_info.lv = 38
        state.player.basic_info.name = Buffer.from('官服玩家').toString('base64')
        state.characterCustomized = true
        delete state.normalStarterAvatar
        grantRewards(tables, state, [
            { itemtype: 10, itemid: 2, itemnum: 4321 },
            { itemtype: 5, itemid: 500023, itemnum: 1 },
            { itemtype: 3, itemid: 300000, itemnum: 7 },
            { itemtype: 9, itemid: 10001, itemnum: 2 },
            { itemtype: 1, itemid: 101010, itemnum: 1 },
            { itemtype: 41, itemid: 500930, itemnum: 1 },
            { itemtype: 41, itemid: 500945, itemnum: 1 },
        ])
        const hero = state.player.heros_info.heros[1],
            pet = state.pets[0],
            soul = state.player.soulessence_infos.soulessences[1]
        if (trained)
            Object.assign(
                state.player.heros_info.heros.find((h) => h.conf_id === 101010),
                {
                    hero_lv: 30,
                    hero_rank: 3,
                    rune_ids: [11, 0, 0, 16, 0],
                    system_skill_levels: [2, 1, 1, 1, 1, 1],
                },
            )
        state.vehicles[0].roulette_pos = 1
        state.vehicles[1].roulette_pos = 2
        state.mountRideId = state.vehicles[1].guid
        state.mountLastRideId = state.vehicles[0].guid
        hero.pet_id = pet.guid
        pet.hero_id = hero.guid
        hero.wguid = soul.guid
        soul.wear_hero = hero.guid
        state.storyIds = [100001, 100101]
    })
    const client = await play('official')
    const capture = (options) => officialCapture(server.protocol, client.trace, options)
    return {
        from,
        store,
        protocol: server.protocol,
        request,
        play,
        capture,
        state: (id) => store.load(id).state,
        accounts: () => store.db.prepare('SELECT id,open_id FROM accounts ORDER BY id').all(),
        preview: (openId, lines) => request('capture-preview', { openId, capture: lines.join('\n') }),
        commit: (token, requestId = randomUUID()) => request('capture-commit', { token, requestId, confirmed: true }),
    }
}
const summary = ({ player, pets, storyIds }) => {
    const wearer = (guid) => player.heros_info.heros.find((hero) => hero.guid === guid)?.conf_id ?? 0
    return {
        name: player.basic_info.name,
        level: player.basic_info.lv,
        gold: player.basic_info.gold,
        heroes: player.heros_info.heros.map((hero) => [hero.conf_id, hero.wguid]).sort(),
        pets: pets.map((pet) => [pet.config_id, pet.lv, wearer(pet.hero_id)]).sort(),
        items: player.sbag_infos.items.map((item) => [item.itemid, item.itemnum]).sort(),
        souls: player.soulessence_infos.soulessences.map((soul) => [soul.guid, soul.id, wearer(soul.wear_hero)]),
        storyIds,
    }
}

test('5008 login stacks replace counts by uint64 identity before import and zero removes only that stack', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert(pos > 0)
    const stack = f.state(f.from).player.sbag_infos.items.find((row) => row.itemid === 300000)
    const a = '1928124339455025196',
        b = '1928124339455025197'
    const delta = (...items) =>
        JSON.stringify({ direction: 'receive', msg: { msgId: 5008, protoData: { sbagInfos: { items } } } })
    lines.splice(
        pos,
        0,
        delta({ guid: a, itemid: 306000, itemnum: 4 }, { guid: b, itemid: 306000, itemnum: 2 }),
        delta(
            { guid: stack.guid, itemnum: 0 },
            { guid: a, itemid: 0, itemnum: 3, itemtype: 0 },
            { guid: b, itemnum: 0 },
        ),
    )
    lines.push(delta({ guid: a, itemnum: 0 }))
    const preview = await f.preview('bag-login-delta', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    assert.deepEqual(preview.data.skipped, [])
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    await f.play('bag-login-delta')
    const saved = f.state(made.data.playerId)
    const items = saved.player.sbag_infos.items
    assert(!items.some((row) => row.itemid === 300000))
    const food = items.filter((row) => row.itemid === 306000)
    assert.equal(food.length, 1)
    assert.equal(food[0].itemnum, 3)
    assert.equal(food[0].itemtype, 3)
    assert.notEqual(food[0].guid, a)
    assert.equal(new Set(items.map((row) => row.guid)).size, items.length)
})

test('6568 and 6563 restore the last usable bar and wheels after bag changes and pet identity remapping', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert(pos > 0)
    const packet = (msgId, protoData) => JSON.stringify({ direction: 'receive', msg: { msgId, protoData } })
    const pet = f.state(f.from).pets[0].guid
    lines.splice(
        pos,
        0,
        packet(6568, { itemInfos: [{ slotId: 1, itemId: 306000 }] }),
        packet(6563, { roulettes: [{ type: 1, guids: [pet], pos: 1 }] }),
        packet(6568, {
            itemInfos: [
                { slotId: 2, itemId: 306000 },
                { slotId: 2, itemId: 306001 },
                { slotId: 4, itemId: 300000 },
                { slotId: 5, itemId: 306002 },
                { slotId: 6, itemId: 306000 },
            ],
        }),
        packet(6563, {
            roulettes: [
                { type: 1, guids: ['111', pet], pos: 2 },
                { type: 3, guids: ['1000001', '306000'], pos: 1 },
            ],
        }),
        packet(5008, {
            sbagInfos: {
                items: [
                    { guid: '90001', itemid: 306000, itemnum: 2 },
                    { guid: '90002', itemid: 306001, itemnum: 1, deadtime: 1 },
                    { guid: '90003', itemid: 1000001, itemnum: 1 },
                ],
            },
        }),
    )
    const preview = await f.preview('shortcut-login', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const client = await f.play('shortcut-login')
    const read = (id) => f.protocol.decode(f.protocol.byId.get(id).rsp, client.trace.find((p) => p.id === id).payload)
    const saved = f.state(made.data.playerId)
    assert.notEqual(saved.pets[0].guid, pet)
    assert.deepEqual(read(6568).item_infos, [{ slot_id: 6, item_id: 306000 }])
    assert.deepEqual(saved.itemShortcuts, read(6568).item_infos)
    const wheels = read(6563).roulettes
    assert.deepEqual(
        wheels.find((r) => r.type === 1),
        { type: 1, guid: ['0', saved.pets[0].guid, ...Array(7).fill('0')], pos: 2 },
    )
    assert.deepEqual(
        wheels.find((r) => r.type === 3),
        { type: 3, guid: ['1000001', ...Array(7).fill('0')], pos: 1 },
    )
})

test('6029 and 5008 restore final equipment, deletions and changed hero bindings on import', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert(pos > 0)
    const packet = (msgId, protoData) => JSON.stringify({ direction: 'receive', msg: { msgId, protoData } })
    const hero = f.state(f.from).player.heros_info.heros.find((h) => h.wguid)
    const soul = { guid: 10, id: 10001, lv: 1, rank: 1, advance: 1, exp: 0, lock: false }
    const ornament = { guid: 10, id: 1010211, quality: 1, lv: 0 }
    lines.splice(
        pos,
        0,
        packet(6031, { ornaments: [ornament, { ...ornament, guid: 11 }] }),
        packet(6029, {
            ornaments: [
                { ...ornament, lock: true },
                { guid: 11, del: true },
                { ...ornament, guid: 12 },
            ],
            guids: [12],
            smeltNum: 2,
        }),
        packet(5008, {
            soulessenceInfos: {
                soulessences: [soul, { ...soul, guid: 18, id: 10008 }],
                delPos: [hero.wguid, 18],
                cfgStoryIds: [10001],
            },
            herosInfo: { heros: [{ guid: hero.guid, wguid: 10, oguids: [10, 11, 12] }] },
        }),
        packet(5008, { soulessenceInfos: { soulessences: [{ ...soul, lock: true }], cfgStoryIds: [10001, 10008] } }),
    )
    const preview = await f.preview('equip-login', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    assert.deepEqual(preview.data.skipped, [])
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    await f.play('equip-login')
    const saved = f.state(made.data.playerId)
    const wearer = saved.player.heros_info.heros.find((h) => h.conf_id === hero.conf_id)
    const bag = saved.player.soulessence_infos.soulessences
    assert.equal(bag.length, 2)
    assert(!bag.some((s) => s.guid === hero.wguid || s.guid === 18))
    assert.equal(bag.find((s) => s.guid === 10).lock, true)
    assert.equal(bag.find((s) => s.guid === 10).wear_hero, wearer.guid)
    assert.equal(wearer.wguid, 10)
    // Login pads the three transmitted positions to the five current accessory slots.
    assert.deepEqual(wearer.oguid, [10, 0, 0, 0, 0])
    assert.deepEqual(saved.soulEssenceStoryRecords, [10001, 10008])
    assert(saved.soulessenceAcquisition.seen.includes(10008))
    assert.equal(saved.ornaments.length, 1)
    assert.equal(saved.ornaments[0].wear_hero, wearer.guid)
    assert.equal(saved.ornaments[0].lock, true)
    assert.equal(saved.ornamentSmeltNum, 2)
    assert.equal(saved.nextEssenceGuid, 19)
    assert.equal(saved.nextOrnamentGuid, 13)
})

test('5008 login preserves field presence and clears zero wallet mirrors without replacing account identity', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert(pos > 0)
    const src = f.state(f.from).player.basic_info
    assert.equal(src.gold, 4321)
    const type = f.protocol.byId.get(5008).rsp
    const sync = (data, protoData) =>
        JSON.stringify({
            direction: 'receive',
            msg: { msgId: 5008, bytes: f.protocol.encode(type, data).toString('base64'), protoData },
        })
    lines.splice(
        pos,
        0,
        sync({ basic_info: { lv: 39, exp: 18, language: 1 } }, { basicInfo: { lv: 39, exp: 18, language: 1 } }),
        sync(
            {
                basic_info: { exp: 0, id: 9999, team_id: '120' },
                attr_infos: { attrs: [{ attr_id: 2, attr_val: '0' }] },
            },
            {
                basicInfo: { lv: 0, language: 0, exp: 0, id: 9999, teamId: 120 },
                attrInfos: { attrs: [{ attrId: 2, attrVal: 0 }] },
            },
        ),
    )
    const preview = await f.preview('captured-profile', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    await f.play('captured-profile')
    const { basic_info: basic, attr_infos: balances } = f.state(made.data.playerId).player
    assert.equal(basic.id, made.data.playerId)
    assert.notEqual(basic.team_id, '120')
    assert.equal(basic.name, src.name)
    assert.equal(basic.lv, 39)
    assert.equal(basic.language, 1)
    assert.equal(basic.exp, 0)
    assert.equal(basic.gold, 0)
    assert.equal(balances.attrs.find((a) => a.attr_id === 2).attr_val, '0')
})

test('5008 hero updates precede identity remapping and rune normalization without importing trial actors', async (t) => {
    const f = await fixture(t, { trained: true })
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert(pos > 0)
    const src = f.state(f.from).player.heros_info.heros.find((row) => row.conf_id === 101010)
    const extra = '72057599819588082'
    const sync = (herosInfo) => JSON.stringify({ direction: 'receive', msg: { msgId: 5008, protoData: { herosInfo } } })
    const fresh = {
        guid: extra,
        confId: 108001,
        heroLv: 2,
        heroRank: 1,
        heroExp: 11,
        systemSkillLevels: [1, 1, 1, 1, 1, 1],
        type: 0,
    }
    lines.splice(
        pos,
        0,
        sync({
            heros: [
                { guid: src.guid, heroLv: 31, heroExp: 100, favorabilityLv: 2, systemSkillLevels: [5, 3, 1, 2, 1, 1] },
                fresh,
                { ...fresh, guid: '72057599819588083', confId: 108002, trail: true, type: 2 },
            ],
        }),
        sync({
            heros: [
                { guid: src.guid, heroExp: 0, favorabilityExp: 12 },
                { guid: extra, heroExp: 22 },
            ],
            battleInfos: [{ heroId: src.guid, hp: 152, sp: 8, aliveState: 0 }],
        }),
    )
    const preview = await f.preview('hero-update', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const client = await f.play('hero-update')
    const roster = f.state(made.data.playerId).player.heros_info
    const hero = roster.heros.find((row) => row.conf_id === 101010)
    assert.equal(hero.hero_lv, 31)
    assert.equal(hero.hero_exp, 0)
    assert.equal(hero.favorability_lv, 2)
    assert.equal(hero.favorability_exp, 12)
    assert.deepEqual(hero.system_skill_levels, [3, 1, 1, 1, 1, 1])
    assert.equal(roster.battle_infos.find((row) => row.hero_id === hero.guid).hp, 152)
    assert.equal(roster.heros.find((row) => row.conf_id === 108001).hero_exp, 22)
    assert(!roster.heros.some((row) => row.conf_id === 108002))
    const entry = f.protocol.decode(f.protocol.byId.get(5001).rsp, client.trace.find((p) => p.id === 5001).payload)
    assert.deepEqual(
        entry.data.heros_info.heros.find((h) => h.guid === hero.guid).system_skill_levels,
        [5, 3, 1, 2, 1, 1],
    )
})

test('5008 formation updates replace only the named team slots and preserve omitted control and name', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert(pos > 0)
    const initial = f.state(f.from).player
    const [a, b] = initial.heros_info.heros
    const extra = '72057599819588082'
    const name = Buffer.from('新队').toString('base64')
    const sync = (data) => JSON.stringify({ direction: 'receive', msg: { msgId: 5008, protoData: data } })
    lines.splice(
        pos,
        0,
        sync({
            herosInfo: {
                heros: [
                    {
                        guid: extra,
                        confId: 108001,
                        heroLv: 2,
                        heroRank: 1,
                        type: 0,
                        systemSkillLevels: [1, 1, 1, 1, 1, 1],
                    },
                ],
            },
            groupMgrs: [
                {
                    type: 1,
                    groups: [
                        {
                            id: 2,
                            groupName: name,
                            control: extra,
                            heros: [{ heroId: extra }, { heroId: b.guid }, { heroId: a.guid }],
                        },
                    ],
                },
            ],
        }),
        sync({ groupMgrs: [{ type: 1, groups: [{ id: 2, heros: [{ heroId: b.guid }, { heroId: extra }] }] }] }),
        sync({
            groupMgrs: [
                { type: 1, curGroup: 2, lastGroup: 1, groups: [] },
                { type: 8, curGroup: 1, groups: [{ id: 1, control: a.guid, heros: [{ heroId: a.guid }] }] },
            ],
        }),
    )
    const preview = await f.preview('group-update', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const client = await f.play('group-update')
    const data = f.protocol.decode(
        f.protocol.byId.get(5001).rsp,
        client.trace.find((row) => row.id === 5001).payload,
    ).data
    const normal = data.group_mgrs.find((m) => m.type === 1)
    const saved = f.state(made.data.playerId).player.group_mgrs.find((m) => m.type === 1)
    const guid = (id) => data.heros_info.heros.find((h) => h.conf_id === id).guid
    assert.equal(normal.cur_group, 2)
    assert.equal(saved.last_group, 1)
    assert(normal.groups.find((g) => g.id === 1).heros.some((slot) => slot.hero_id === guid(a.conf_id)))
    const team = normal.groups.find((g) => g.id === 2)
    assert.equal(team.group_name, name)
    assert.equal(team.control, guid(108001))
    assert.deepEqual(
        team.heros.map((slot) => slot.hero_id),
        [guid(b.conf_id), guid(108001), '0'],
    )
    assert(!data.group_mgrs.some((m) => m.type === 8 && m.groups.length))
})

test('5008 guide progress keeps group completion and positive steps separately through import', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert(pos > 0)
    const push = (infos) =>
        JSON.stringify({ direction: 'receive', msg: { msgId: 5008, protoData: { guideInfos: { infos } } } })
    lines.splice(
        pos,
        0,
        push([
            { id: 302, subId: 30201, complete: true },
            { id: 1001, complete: true },
        ]),
        push([
            { id: 1001, subId: 100001, complete: true },
            { id: 302, subId: 30201, complete: true },
        ]),
    )
    const preview = await f.preview('guide-update', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const client = await f.play('guide-update')
    const saved = f.state(made.data.playerId)
    assert.equal(guideGroupComplete(saved, 1001), true)
    assert.equal(guideGroupComplete(saved, 302), false)
    const entry = f.protocol.decode(f.protocol.byId.get(5001).rsp, client.trace.find((row) => row.id === 5001).payload)
    assert.deepEqual(
        entry.data.guide_infos.infos
            .filter((row) => [302, 1001].includes(row.id))
            .map((row) => [row.id, row.sub_id ?? 0]),
        [
            [302, 30201],
            [1001, 0],
            [1001, 100001],
        ],
    )
})

test('a captured login becomes a new player that can log in', async (t) => {
    const f = await fixture(t, { trained: true }),
        source = f.state(f.from)
    // The recorder may stop in the middle of a line.
    const { status, data } = await f.preview('imported', [...f.capture(), '{"timestamp":"2026'])
    assert.equal(status, 200, JSON.stringify(data))
    assert.deepEqual(data.missing, [])
    assert.deepEqual(data.skipped, [])
    assert.equal(f.accounts().length, 1, 'a preview creates nothing')

    const requestId = randomUUID(),
        made = await f.commit(data.token, requestId)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const id = made.data.playerId
    assert.deepEqual(f.accounts().at(-1), { id, open_id: 'imported' })
    assert.equal((await f.commit(data.token, requestId)).data.repeated, true)
    assert.equal(f.accounts().length, 2)

    const state = f.state(id)
    assert.deepEqual(summary(state), summary(source))
    assert(state.pets.every((pet) => parsePetGuid(pet.guid).ownerId === id))
    assert(
        state.pets.every((pet) => pet.type === 1),
        'wire PT_NORMAL must restore the internal permanent marker',
    )
    assert(state.player.heros_info.heros.every((hero) => Number(BigInt(hero.guid) & 0xffffffffn) === id))
    assert.equal(Buffer.from(state.player.basic_info.account, 'base64').toString(), 'imported')

    const imported = await f.play('imported')
    const vehicles = f.state(id).vehicles
    assert.equal(vehicles.length, 2)
    assert(vehicles.every((row) => (BigInt(row.guid) & 0xffffffffn) === BigInt(id)))
    assert.equal(f.state(id).mountRideId, vehicles.find((v) => v.roulette_pos === 2).guid)
    assert.equal(f.state(id).mountLastRideId, vehicles.find((v) => v.roulette_pos === 1).guid)
    const saved = f.state(id).player.heros_info.heros.find((h) => h.conf_id === 101010)
    assert.deepEqual(saved.system_skill_levels, [2, 1, 1, 1, 1, 1])
    const projected = f.protocol.decode(
        f.protocol.byId.get(5001).rsp,
        imported.trace.find((p) => p.id === 5001).payload,
    )
    const shown = projected.data.heros_info.heros.find((h) => h.conf_id === 101010)
    assert.deepEqual(shown.system_skill_levels, [4, 3, 1, 2, 1, 1])
    assert.equal(f.accounts().length, 2, 'the login finds the imported account')
    assert.deepEqual(summary(f.state(id)), summary(source))
    const { data: given } = await f.request('execute', {
        playerId: id,
        expectedOnline: true,
        requestId: randomUUID(),
        command: 'give',
        args: ['5', '500023', '1'],
    })
    assert.equal(given.persisted, true, JSON.stringify(given))
    const pets = f.state(id).pets.map((pet) => pet.guid)
    assert.equal(pets.length, source.pets.length + 1)
    assert.equal(new Set(pets).size, pets.length)
    assert.equal(
        (await f.request('operations')).data.items.some((row) => row.command === 'account-import'),
        true,
    )
})

test('release counters use the 04:00 reset and ignore untimed rows and prior business days', () => {
    const state = {}
    const reset = Date.parse('2026-12-29T04:00:00+08:00') / 1000
    restoreCapturedRelease(
        state,
        'pet',
        [
            { last_free_time: reset - 1, free_reward_num: 30 },
            { last_free_time: reset, free_reward_num: 7 },
            { last_free_time: 0, free_reward_num: 0 },
        ],
        reset + 1,
        4,
    )
    assert.deepEqual(releaseFields(state, 'pet', reset + 1, 4), { last_free_time: reset, free_reward_num: 7 })
    assert.equal(releaseFields(state, 'pet', reset + 86400, 4).free_reward_num, 0)
    restoreCapturedRelease(
        state,
        'egg',
        [{ last_free_time: reset - 1, free_reward_num: 4 }, { free_reward_num: 9 }],
        reset + 1,
        4,
    )
    assert.equal(state.releaseLedgers.egg, undefined)
})

test('6517 and 6518 merge login rows, remove instances and keep species, empty box names and the last hatch card', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert.ok(pos > 0)
    const add = (msgId, protoData) => JSON.stringify({ direction: 'receive', msg: { msgId, protoData } })
    const removed = f.state(f.from).pets[0].guid
    const lastFreeTime = Math.floor(Date.now() / 1000)
    const boxName = Buffer.from('空房').toString('base64')
    const egg = { guid: 9, configid: 50001001, hatchState: 0, lockState: false }
    lines.splice(
        pos,
        0,
        add(6517, { freeRewardNum: 29, lastFreeTime }),
        add(6517, {
            recordPets: [500023, 500035],
            lockBoxIds: [7, 4],
            petInfos: { guids: [removed] },
            freeRewardNum: 0,
            lastFreeTime: 0,
        }),
        add(6547, { boxInfos: [{ id: 7, boxName }] }),
        add(6518, { eggInfos: { eggs: [egg, { ...egg, guid: 12 }] }, defaultCatchCardId: 1000001 }),
        add(6518, { eggInfos: { eggs: [{ ...egg, lockState: true }], guids: [12] }, defaultCatchCardId: 1000002 }),
    )
    const preview = await f.preview('split-pets', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    assert.deepEqual(preview.data.skipped, [])
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const client = await f.play('split-pets')
    const read = (id) => f.protocol.decode(f.protocol.byId.get(id).rsp, client.trace.find((p) => p.id === id).payload)
    const saved = f.state(made.data.playerId)
    assert.equal(saved.pets.length, 0)
    assert.ok(saved.player.heros_info.heros.every((h) => !h.pet_id || h.pet_id === '0'))
    assert.ok(saved.petGuidAllocation.nextIndex > parsePetGuid(removed).index)
    assert.deepEqual(read(6517).record_pets, [500023, 500035])
    assert.deepEqual(read(6517).lock_box_id, [4, 7])
    assert.equal(read(6547).box_infos.find((r) => r.id === 7).box_name, boxName)
    const eggs = read(6518)
    assert.deepEqual(
        eggs.egg_infos.eggs.map((e) => [e.guid, e.lock_state]),
        [[9, true]],
    )
    assert.equal(saved.nextEggGuid, 13)
    assert.equal(eggs.default_catch_card_id, 1000002)
    assert.equal(read(6517).free_reward_num, 29)
    assert.equal(read(6517).last_free_time, lastFreeTime)
    await client.call('GMCommand', { command: Buffer.from('give 5 500001 2').toString('base64') })
    const ids = f.state(made.data.playerId).pets.map((row) => row.guid)
    assert.equal(ids.length, 2)
    for (const guid of ids) await client.call('PetLock', { guid, lock_operate: false })
    const release = await client.call('DelPet', { pet_list: ids })
    assert.equal(release.data.rewards.find((row) => row.itemid === 402000).itemnum, 1)
    assert.equal(f.state(made.data.playerId).releaseLedgers.pet.count, 30)
})

test('11020 import preserves survey-only progress without ownership and promotes the same row on first gain', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert.ok(pos > 0)
    const row = {
        petId: 500370,
        had: false,
        lv: 2,
        exp: 0,
        rewardedLv: 1,
        reportRewardTimes: 0,
        surveyCount: 0,
        obtainCount: 0,
        source: 5,
        tasks: [
            { taskId: 2144, count: 3 },
            { taskId: 2148, count: 0 },
            { taskId: 2155, count: 0 },
        ],
    }
    lines.splice(pos, 0, JSON.stringify({ direction: 'receive', msg: { msgId: 11020, protoData: { infos: [row] } } }))
    const preview = await f.preview('seen-import', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    assert.deepEqual(preview.data.skipped, [])
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    const client = await f.play('seen-import')
    const state = () => f.state(made.data.playerId)
    const book = () =>
        f.protocol
            .decode(f.protocol.byId.get(11020).rsp, client.trace.filter((p) => p.id === 11020).at(-1).payload)
            .infos.filter((r) => r.pet_id === row.petId)
    const seen = book()
    assert.equal(seen.length, 1)
    assert.deepEqual(
        [
            seen[0].had,
            seen[0].source,
            seen[0].lv,
            seen[0].tasks[0].count,
            seen[0].obtain_count,
            seen[0].report_reward_times,
            seen[0].survey_count,
        ],
        [false, 5, 2, 3, 0, 0, 0],
    )
    assert.ok(!state().recordPets.includes(row.petId))
    assert.ok(!state().pets.some((p) => p.config_id === row.petId))
    await client.call('GMCommand', { command: Buffer.from('give 5 500370 1').toString('base64') })
    const gained = book()
    assert.equal(gained.length, 1)
    // The acquired pet can also complete aptitude tasks, in addition to the
    // three historical casts. Only the cast progress must stay fixed.
    assert.deepEqual([gained[0].had, gained[0].obtain_count, gained[0].tasks[0].count], [true, 1, 3])
    assert.ok(gained[0].lv >= seen[0].lv)
    assert.equal(gained[0].lv, state().petHandbook[row.petId].lv)
    assert.equal(gained[0].rewarded_lv, 1)
    assert.equal(state().recordPets.filter((id) => id === row.petId).length, 1)
})

test('5104 capture merges decorations and restores only evidenced permanent titles on 10300', async (t) => {
    const f = await fixture(t)
    const lines = f.capture().map((line) => {
        const { msg } = JSON.parse(line)
        if (msg.msgId === 5001 && msg.protoData.data) {
            // Preserve uint64 values in the original recorder text.
            return line
                .replace(/"basicInfo":\{/, '"basicInfo":{"preffixTitle":171003,"suffixTitle":172002,')
                .replace(/"profileFrame":10201/, '"profileFrame":10226')
        }
        return line
    })
    const add = (msgId, protoData) => JSON.stringify({ direction: 'receive', msg: { msgId, protoData } })
    const pos = lines.findIndex(
        (line) => JSON.parse(line).msg.msgId === f.protocol.byName.get('CSProtoEnterWorldMap').id,
    )
    assert.ok(pos > 0)
    lines.splice(
        pos,
        0,
        add(5104, {
            bags: [
                { config: 10222, num: 1 },
                { config: 10226, num: 1 },
                { config: 10227, num: 1, deadtime: 1 },
            ],
        }),
        add(5104, {
            bags: [
                { config: 10222, num: 3 },
                { config: 10226, deleted: true },
            ],
        }),
        add(10300, {
            infos: [
                { id: 171004, type: 1 },
                { id: 172008, type: 2 },
                { id: 172006, type: 2, deadtime: 1 },
            ],
        }),
    )
    const preview = await f.preview('card-import', lines)
    assert.equal(preview.status, 200, JSON.stringify(preview.data))
    assert.equal(preview.data.skipped.filter((x) => x.includes('称号')).length, 2)
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    const client = await f.play('card-import')
    const state = f.state(made.data.playerId)
    const { bags } = f.protocol.decode(f.protocol.byId.get(5104).rsp, client.trace.find((p) => p.id === 5104).payload)
    assert.deepEqual(
        bags.filter((x) => x.config === 10222).map((x) => x.num),
        [3],
    )
    assert.ok(!bags.some((x) => x.config === 10226 || x.config === 10227))
    assert.equal(state.player.basic_info.stand_plates.profile_frame, 10201)
    const titles = await client.call('TitleGetList', {})
    assert.deepEqual(titles.data.infos.map((row) => row.id).sort(), [171000, 171003, 171004, 172000, 172002])
    await client.call('TitleChange', { type: 1, id: 171004 })
    await client.call('TitleChange', { type: 1, id: 171003 })
    assert.equal(f.state(made.data.playerId).player.basic_info.preffix_title, 171003)
})

test('9700 import reports missing and malformed pools without discarding other claims', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const index = lines.findIndex((line) => JSON.parse(line).msg.msgId === 9700)
    assert(index >= 0)
    const packet = JSON.parse(lines[index])
    packet.msg.protoData = {
        gachaPools: [
            { gachaPool: { poolId: 9001, poolDrawCount: 250, receivedSelfChooseCount: 2 } },
            {
                gachaPool: { poolId: 1001, poolDrawCount: 15, lastGachaTime: 1790000000 },
                pities: [
                    { pityId: 101, pityCount: 7 },
                    { pityId: 101, pityCount: 3 },
                ],
            },
            { gachaPool: { poolId: 4294967295, poolDrawCount: 77 }, pities: [{ pityId: 101, pityCount: 77 }] },
        ],
    }
    lines[index] = JSON.stringify(packet)
    const preview = await f.preview('pool-isolation', lines)
    assert.equal(preview.status, 200)
    assert.equal(preview.data.skipped.length, 2)
    assert(preview.data.skipped.some((text) => text.includes('1001')))
    assert(preview.data.skipped.some((text) => text.includes('4294967295')))
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    const client = await f.play('pool-isolation')
    const pools = f.protocol.decode(
        f.protocol.byId.get(9700).rsp,
        client.trace.find((p) => p.id === 9700).payload,
    ).gacha_pools
    const get = (id) => pools.find((p) => p.gacha_pool.pool_id === id)
    assert.equal(get(9001).gacha_pool.received_self_choose_count, 2)
    assert.equal(get(9001).gacha_pool.pool_draw_count, 250)
    assert.equal(get(4294967295), undefined)
    assert(get(1001).pity.every((row) => row.pity_count === 0))
})

test('9700 sparse capture keeps pity and independent claim counters after login', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const row = lines.findIndex((line) => JSON.parse(line).msg.msgId === 9700)
    assert(row >= 0)
    const packet = JSON.parse(lines[row])
    packet.msg.protoData = {
        gachaPools: [
            {
                gachaPool: { poolId: 1001, poolDrawCount: 31, lastGachaTime: 1790000005, receivedStageCount: 10 },
                pities: [
                    { pityId: 101, pityCount: 4 },
                    { pityId: 103, pityCount: 1 },
                ],
            },
            {
                gachaPool: { poolId: 1002, poolDrawCount: 18, lastGachaTime: 1790000000 },
                pities: [{ pityId: 101, pityCount: 18 }],
            },
            { gachaPool: { poolId: 9001, poolDrawCount: 250, receivedSelfChooseCount: 2 } },
        ],
    }
    lines[row] = JSON.stringify(packet)
    const preview = await f.preview('pity-import', lines)
    assert.equal(preview.status, 200)
    assert.deepEqual(preview.data.skipped, [])
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    const client = await f.play('pity-import')
    const pools = f.protocol.decode(
        f.protocol.byId.get(9700).rsp,
        client.trace.find((p) => p.id === 9700).payload,
    ).gacha_pools
    const get = (id) => pools.find((p) => p.gacha_pool.pool_id === id)
    assert.equal(get(1001).gacha_pool.received_stage_count, 10)
    assert.equal(get(1002).gacha_pool.received_stage_count, 0)
    assert.equal(get(9001).gacha_pool.received_self_choose_count, 2)
    for (const id of [1001, 1002])
        assert.deepEqual(
            get(id).pity.map((p) => p.pity_count),
            [4, 1, 0],
        )
})

test('7612 import keeps the last own visit list without importing live visitors', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const response = (creatorId, visitorPid) =>
        JSON.stringify({
            direction: 'receive',
            msg: {
                msgId: 7612,
                protoData: {
                    creatorId,
                    records: [
                        { visitorPid, visitorName: Buffer.from('访客').toString('base64'), visitTime: 1700000000 },
                    ],
                },
            },
        })
    lines.push(response(f.from, 42), response(f.from, 43), response(f.from + 1, 44))
    const preview = await f.preview('visit-import', lines)
    assert.equal(preview.status, 200)
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    assert.deepEqual(
        f.state(made.data.playerId).homeVisitRecords.map((r) => r.visitor_pid),
        [43],
    )
})

test('9512 grid capture preserves a longer observed crisis deadline without starting a new timer', async (t) => {
    const f = await fixture(t)
    const lines = f.capture()
    const at = lines.map((line) => JSON.parse(line)).find((r) => r.direction === 'receive' && r.msg.msgId === 5001).msg
        .protoData.time
    const end = at + 54000
    const idx = lines.findIndex((line) => JSON.parse(line).msg.msgId === 9512)
    const history = JSON.parse(lines[idx])
    history.msg.protoData = {
        camps: [
            { dungeonId: 3024, status: 0, enableEndTime: end },
            { dungeonId: 3204, status: 0, enableEndTime: at + 57601 },
        ],
    }
    lines[idx] = JSON.stringify(history)
    lines.push(JSON.stringify({ direction: 'send', msg: { msgId: 9171, protoData: { objIndexs: [{}] } } }))
    const preview = await f.preview('grid-crisis-import', lines)
    assert.equal(preview.status, 200)
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    const state = f.state(made.data.playerId)
    assert.deepEqual(state.crisisSurprise?.open, { 3024: end })
    const client = await f.play('grid-crisis-import')
    const camp = f.protocol.decode(
        f.protocol.byId.get(9512).rsp,
        client.trace.find((row) => row.id === 9512).payload,
    ).camp
    assert.equal(camp.find((row) => row.dungeon_id === 3024).enable_end_time, end)
    assert(!client.trace.some((row) => row.id === 9555))
})

test('9512 import matches stage, dungeon and scene without converting historical times or scores to local claims', async (t) => {
    const f = await fixture(t)
    const history = (stageId, dungeonId, dungeonSceneId, clearanceTime, score = 0) => ({
        stageId,
        dungeonId,
        dungeonSceneId,
        status: 4,
        star: 7,
        score,
        startTime: 1796407434597,
        endTime: 1796407434597 + clearanceTime + 5219,
        clearanceTime,
    })
    const rows = [
        history(10201, 3680, 656, 87124),
        history(10201, 3001, 620, 173619, 850),
        history(102, 35751, 6904, 106816),
        history(10203, 31270, 99999, 77456),
        { ...history(10102, 3030, 630, 999, 649), status: 0 },
        { dungeonId: 3022, status: 0, star: 1, score: 649, enableEndTime: 0 },
        { dungeonId: 3203, status: 0, star: 1, score: 649, enableEndTime: 1796767983 },
    ]
    const lines = f.capture().map((line) => {
        const { msg } = JSON.parse(line)
        if (msg.msgId === 9512) msg.protoData = { camps: rows }
        else if (msg.msgId === 11600)
            msg.protoData = {
                infos: [10201, 10203].map((materialId) => ({ materialId, materialStar: 7, successCount: 3 })),
            }
        else return line
        return JSON.stringify({ direction: 'receive', msg })
    })
    const preview = await f.preview('history-import', lines)
    assert.equal(preview.status, 200)
    assert.deepEqual(preview.data.skipped, [])
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    const client = await f.play('history-import')
    const state = f.state(made.data.playerId)
    const camp = f.protocol.decode(
        f.protocol.byId.get(9512).rsp,
        client.trace.find((row) => row.id === 9512).payload,
    ).camp
    for (const r of rows.slice(0, 3)) {
        const saved = camp.find((row) => row.dungeon_id === r.dungeonId)
        assert.deepEqual(
            [saved.start_time, saved.end_time, saved.clearance_time, saved.score],
            [String(r.startTime), String(r.endTime), String(r.clearanceTime), r.score],
        )
    }
    assert.equal(camp.find((row) => row.dungeon_id === 31270).clearance_time, '0')
    assert(!camp.some((row) => row.dungeon_id === 3030 && row.status === 4))
    for (const saved of rows.slice(-2)) {
        const archived = camp.find((row) => row.dungeon_id === saved.dungeonId)
        assert.deepEqual(
            [archived.status, archived.star, archived.score, archived.enable_end_time],
            [0, 1, 649, saved.enableEndTime],
        )
    }
    assert.deepEqual(Object.keys(state.crisisDungeons.records), ['10201'])
    assert.deepEqual(state.crisisSurprise.open, {})
    assert.equal(state.materialDungeonRecords[10201].success_count, 3)
    assert.equal(state.materialDungeonRecords[10201].bestSoloTime, undefined)
    assert.equal(state.crisisDungeons.records[10201].score, 0)
    assert.deepEqual(state.crisisDungeons.victories, {})
    assert.deepEqual(state.crisisDungeons.claims, {})
})

test('10400 captured deletion keeps completed attendance closed without inventing sign receipts', async (t) => {
    const f = await fixture(t)
    const lines = f.capture().map((line) => {
        const { msg } = JSON.parse(line)
        if (msg.msgId !== 10400) return line
        msg.protoData.activitys = msg.protoData.activitys?.filter((row) => row.id !== 2001)
        msg.protoData.delActivitys = [2001, 2002, 70001]
        return JSON.stringify({ direction: 'receive', msg })
    })
    const preview = await f.preview('closed-cards', lines)
    assert.equal(preview.status, 200)
    assert.deepEqual(preview.data.skipped, [])
    const made = await f.commit(preview.data.token)
    assert.equal(made.status, 200)
    const id = made.data.playerId
    f.store.transact(id, 0, (s) => {
        s.taskRecords = [{ task_id: 106010, count: 1 }]
        s.tasks = []
    })
    const client = await f.play('closed-cards')
    const frames = client.trace
        .filter((p) => p.id === 10400)
        .map((p) => f.protocol.decode(f.protocol.byId.get(10400).rsp, p.payload))
    const removed = frames.flatMap((m) => m.del_activitys)
    assert(removed.includes(2001) && removed.includes(70001))
    assert(!removed.includes(2002))
    assert(!frames.some((m) => m.activitys.some((r) => r.id === 2001 || r.id === 70001)))
    assert(!client.trace.some((p) => p.id === 10772))
    const before = structuredClone(f.state(id).activities[2001])
    assert.equal(before.sign.reward_count, 0)
    assert.equal(before.sign.count, 0)
    const result = await client.call('ActivityDailySign', { u32: 2001 })
    assert.equal(result.frame.error, ErrorCode.ActivityNotOpen)
    assert.deepEqual(f.state(id).activities[2001], before)
})

test('nothing is imported while a part of the login is missing', async (t) => {
    const f = await fixture(t),
        lines = f.capture(),
        missing = async (rows) => {
            const { status, data } = await f.preview('imported', rows)
            assert.equal(status, 200, JSON.stringify(data))
            assert.equal(data.token, undefined)
            assert(data.missing.length && data.missing.every((row) => row.data && row.action))
            return data.missing.map((row) => row.data).join()
        },
        without = (id) => lines.filter((line) => JSON.parse(line).msg.msgId !== id)
    const enter = lines.findIndex((line) => {
        const { direction, msg } = JSON.parse(line)
        return direction === 'receive' && msg.msgId === 5001
    })
    assert.match(await missing(lines.slice(enter + 1)), /登录时下发的玩家数据/)
    assert.match(await missing(lines.slice(1)), /登录开头/)
    assert.match(await missing(f.capture({ entered: false })), /大世界/)
    assert.match(await missing(without(6517)), /漏录.*奇波列表/)
    assert.match(await missing(without(5900)), /邮箱概况/)
    assert.match(await missing(f.capture({ unclaimed: 2 })), /2 封附件未领取的邮件/)
    assert.equal((await f.preview('imported', ['hello'])).status, 400)
    assert.equal(f.accounts().length, 1)
})

test('mail capture restores the initial summary version across historical claims, deletes and later delivery', async (t) => {
    const f = await fixture(t)
    const now = Math.floor(Date.now() / 1000)
    const lines = f.capture()
    const receive = (msgId, protoData) => JSON.stringify({ direction: 'receive', msg: { msgId, protoData } })
    const base = 9007199254740993n
    const version = (i) => String(base + BigInt(i))
    const mail = (i, claimed = false) => ({
        mailId: String(1931000000000000000n + BigInt(i)),
        createTime: now - 60,
        gmId: '9123456789012345678',
        businessEventTime: now - 90,
        read: claimed,
        claimed,
        reward: { rewards: [{ itemtype: 10, itemid: 2, itemnum: 99 }] },
    })
    const upsert = (m) => ({ type: 1, mailId: m.mailId, mail: m })
    const delta = (i, changes) => ({ baseVersion: version(i - 1), mailboxVersion: version(i), changes })
    const summary = { totalVisibleCount: 2, unclaimedRewardMailCount: 1, mailboxVersion: version(3) }
    lines[lines.findIndex((line) => JSON.parse(line).msg.msgId === 5900)] = receive(5900, { summary })
    lines.push(
        receive(5901, { mailboxVersion: version(0), mails: [mail(5)] }),
        receive(5902, { deltas: [delta(2, [upsert(mail(1, true)), { type: 2, mailId: mail(2).mailId }])] }),
        receive(5901, { mailboxVersion: version(1), mails: [mail(1), mail(2)] }),
        receive(5907, { delta: delta(4, [upsert(mail(4))]) }),
    )
    const gap = await f.preview('import-mail-gap', lines)
    assert.ok(gap.data.missing.some((m) => m.data.includes('1 封附件未领取')))
    lines.push(receive(5902, { deltas: [delta(3, [upsert(mail(3))])] }))
    const { data } = await f.preview('import-mail-snapshot', lines)
    assert.deepEqual(data.missing, [])
    const { playerId } = (await f.commit(data.token)).data
    const client = await f.play('import-mail-snapshot')
    const result = await client.call('ListMails', { list_type: 1, limit: 20 })
    const imported = result.data.mails.filter((m) => m.gm_id === mail(1).gmId)
    assert.deepEqual(
        imported.map((m) => [m.mail_id, m.claimed]),
        [
            [mail(3).mailId, false],
            [mail(1).mailId, true],
        ],
    )
    assert.equal(imported[0].business_event_time, now - 90)
    const before = f.state(playerId).player.basic_info.gold
    await client.call('MailClaim', {
        mails: [{ mail_id: mail(1).mailId }],
        selector: 1,
        request_id: Buffer.alloc(16, 7).toString('base64'),
    })
    assert.equal(f.state(playerId).player.basic_info.gold, before)
})

test('unclaimed mails come along once the mailbox was opened', async (t) => {
    const f = await fixture(t),
        now = Math.floor(Date.now() / 1000)
    const mail = {
        mail_id: '1931000000000000001',
        create_time: now - 60,
        title: Buffer.from('补偿').toString('base64'),
        reward: { rewards: [{ itemtype: 10, itemid: 2, itemnum: 99 }] },
        visible_time: now - 60,
        expire_time: now + 86400,
        read: false,
        claimed: false,
    }
    const expired = { ...mail, mail_id: '1931000000000000002', expire_time: now - 1, read: true, claimed: true }
    const favorite = { ...expired, mail_id: '1931000000000000003', favorite: true }
    const { data } = await f.preview('imported', f.capture({ unclaimed: 1, mails: [mail, expired, favorite] }))
    assert.deepEqual(data.missing, [])
    const { playerId } = (await f.commit(data.token)).data
    const client = await f.play('imported'),
        before = f.state(playerId).player.basic_info.gold
    const list = await client.call('ListMails', { list_type: 1, limit: 20 })
    assert(list.data.mails.some((row) => row.mail_id === mail.mail_id && !row.claimed))
    assert(!list.data.mails.some((row) => row.mail_id === expired.mail_id))
    const kept = list.data.mails.find((row) => row.mail_id === favorite.mail_id)
    assert.ok(kept.favorite && kept.claimed)
    assert.equal(kept.expire_time, favorite.expire_time)
    const removed = await client.call('MailFavorite', { mail_id: favorite.mail_id, favorite: false })
    assert.equal(removed.data.code, 0)
    assert.ok(removed.data.delta.changes.some((change) => change.type === 2 && change.mail_id === favorite.mail_id))
    assert.equal(f.state(playerId).player.basic_info.gold, before)
    const claim = await client.call('MailClaim', {
        selector: 1,
        mails: [{ mail_id: mail.mail_id }],
        request_id: Buffer.alloc(16, 5).toString('base64'),
    })
    assert.equal(claim.data.code, 0)
    assert.equal(f.state(playerId).player.basic_info.gold, before + 99)
})

test('an openid that has an account is never overwritten', async (t) => {
    const f = await fixture(t),
        lines = f.capture(),
        before = summary(f.state(f.from))
    const taken = await f.preview('official', lines)
    assert.equal(taken.status, 409)
    assert.match(taken.data.message, /已有账号/)
    const { data } = await f.preview('imported', lines)
    await f.play('imported')
    const late = await f.commit(data.token)
    assert.equal(late.status, 409)
    assert.equal(f.accounts().length, 2)
    assert.deepEqual(summary(f.state(f.from)), before)
})
