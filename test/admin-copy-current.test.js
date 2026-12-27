import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { seedPlayer } from '../src/player.js'
import { grantRewards } from '../src/rewards.js'
import { parsePetGuid } from '../src/pet-guid.js'
import { copyPlayerState } from '../src/player-copy.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

const key = 'admin-copy-test-only-administrator-key'
async function fixture(t) {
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
    return {
        store,
        tables,
        protocol: server.protocol,
        request,
        state: (id) => store.load(id).state,
        seed: (openId, level, gold) => {
            const { id } = store.login(openId, (id, open) => seedPlayer(tables, id, open, { mode: 'normal' }))
            store.transact(id, 0, (state) => {
                state.player.basic_info.lv = level
                grantRewards(tables, state, [
                    { itemtype: 10, itemid: 2, itemnum: gold },
                    { itemtype: 5, itemid: 500023, itemnum: 1 },
                ])
            })
            return id
        },
        accounts: () => store.db.prepare('SELECT id,open_id FROM accounts ORDER BY id').all(),
        async play(openId) {
            const client = await connectObtClient(server)
            clients.push(client)
            assert(await client.login(openId))
            return client
        },
        commit: (route, token, requestId = randomUUID()) =>
            request(`players/${route}/account-commit`, { token, requestId, confirmed: true }),
    }
}
const summary = (state) => ({
    gold: state.player.basic_info.gold,
    level: state.player.basic_info.lv,
    heroes: state.player.heros_info.heros.map((hero) => hero.conf_id).sort(),
    pets: state.pets.map((pet) => pet.config_id).sort(),
    items: state.player.sbag_infos.items.map((item) => [item.itemid, item.itemnum]),
})

test('copying to an unknown openid creates the account and it plays on with its own identities', async (t) => {
    const f = await fixture(t),
        from = f.seed('copy-source', 30, 4321)
    f.store.transact(from, 0, (state) => {
        state.friends = [99]
    })
    await f.play('copy-source')
    const source = f.state(from)
    const { status, data } = await f.request(`players/${from}/copy-preview`, { openId: 'copy-new' })
    assert.equal(status, 200, JSON.stringify(data))
    assert.equal(data.created, true)
    assert.equal(f.accounts().length, 1, 'a preview creates nothing')

    const requestId = randomUUID(),
        made = await f.commit(from, data.token, requestId)
    assert.equal(made.status, 200, JSON.stringify(made.data))
    const id = made.data.playerId
    assert.notEqual(id, from)
    assert.deepEqual(f.accounts().at(-1), { id, open_id: 'copy-new' })
    const again = await f.commit(from, data.token, requestId)
    assert.equal(again.data.repeated, true)
    assert.equal(f.accounts().length, 2)

    const copy = f.state(id)
    assert.deepEqual(summary(copy), summary(source))
    assert.equal(copy.friends, undefined)
    assert.equal(Buffer.from(copy.player.basic_info.account, 'base64').toString(), 'copy-new')
    assert(copy.pets.length && copy.pets.every((pet) => parsePetGuid(pet.guid).ownerId === id))
    assert(copy.player.heros_info.heros.every((hero) => Number(BigInt(hero.guid) & 0xffffffffn) === id))
    assert.deepEqual(summary(f.state(from)), summary(source))
    assert.deepEqual(f.state(from).friends, [99])

    const client = await f.play('copy-new')
    assert.equal(f.accounts().length, 2, 'the login finds the copied account')
    const before = f.state(id).pets.length
    const { data: given } = await f.request('execute', {
        playerId: id,
        expectedOnline: true,
        requestId: randomUUID(),
        command: 'give',
        args: ['5', '500023', '1'],
    })
    assert.equal(given.persisted, true, JSON.stringify(given))
    const pets = f.state(id).pets
    assert.equal(pets.length, before + 1)
    assert.equal(new Set(pets.map((pet) => pet.guid)).size, pets.length)
    await client.close()
    assert.equal((await f.request('operations')).data.items.at(-1).command, 'account-copy')
})

test('copying onto an existing account warns, needs it offline and keeps its friends and login', async (t) => {
    const f = await fixture(t),
        from = f.seed('copy-source', 30, 4321),
        to = f.seed('copy-target', 5, 10)
    f.store.transact(to, 0, (state) => {
        state.friends = [77]
    })
    const old = f.state(to)
    for (const target of [{ openId: 'copy-target' }, { targetId: to }]) {
        const { status, data } = await f.request(`players/${from}/copy-preview`, target)
        assert.equal(status, 200, JSON.stringify(data))
        assert.equal(data.created, false)
        assert.equal(data.playerId, to)
        assert.match(data.warnings[0], new RegExp(`UID ${to}.*整个覆盖`))
        assert.equal(data.rollbackBackup.playerId, to)
        assert.equal(data.rollbackBackup.state.player.basic_info.lv, 5)
    }
    const { data } = await f.request(`players/${from}/copy-preview`, { targetId: to })
    const client = await f.play('copy-target')
    assert.equal((await f.commit(to, data.token)).status, 409)
    assert.equal((await f.request(`players/${from}/copy-preview`, { targetId: to })).status, 409)
    await client.close()
    await new Promise((resolve) => setTimeout(resolve, 200))

    const fresh = await f.request(`players/${from}/copy-preview`, { targetId: to }),
        saved = await f.commit(to, fresh.data.token)
    assert.equal(saved.status, 200, JSON.stringify(saved.data))
    const state = f.state(to)
    assert.deepEqual(summary(state), summary(f.state(from)))
    assert.deepEqual(state.friends, [77])
    assert.equal(state.player.basic_info.id, to)
    assert.equal(state.player.basic_info.account, old.player.basic_info.account)
    assert(state.petGuidAllocation.nextIndex >= (old.petGuidAllocation?.nextIndex ?? 1))
    assert.equal(f.accounts().length, 2)
    await f.play('copy-target')
})

test('a copy rejects bad targets and an openid that was registered meanwhile', async (t) => {
    const f = await fixture(t),
        from = f.seed('copy-source', 30, 4321)
    for (const [target, status] of [
        [{ openId: 'copy-source' }, 400],
        [{ targetId: from }, 400],
        [{ targetId: 999 }, 404],
        [{ openId: '' }, 400],
        [{ openId: ' padded' }, 400],
        [{ openId: 'x'.repeat(129) }, 400],
        [{}, 400],
    ])
        assert.equal((await f.request(`players/${from}/copy-preview`, target)).status, status, JSON.stringify(target))
    const { data } = await f.request(`players/${from}/copy-preview`, { openId: 'copy-raced' }),
        raced = f.seed('copy-raced', 7, 1)
    assert.equal((await f.commit(from, data.token)).status, 409)
    assert.equal(f.state(raced).player.basic_info.lv, 7)
    assert.equal(f.accounts().length, 2)
})

test('identities inside texts, keys, presets and cultivation runs follow the new owner', async (t) => {
    const { protocol } = await fixture(t)
    const id = (type, index, owner) => String((BigInt(type) << 56n) | (BigInt(index) << 32n) | BigInt(owner)),
        run = (owner, sequence) => String((BigInt(owner) << 32n) | BigInt(sequence)),
        preset = (owner) =>
            Buffer.from(
                protocol.encode('cs.PetDuelGroupInfo', {
                    pet_guids: [
                        { guid: id(2, 5, owner), id: id(2, 5, owner) },
                        { guid: id(9, 40, owner), id: '40', is_trial: true },
                    ],
                }),
            ).toString('base64')
    const sample = (owner) => ({
        player: {
            basic_info: { id: owner, name: 'QQ==' },
            group_mgrs: [{ groups: [{ pet_duel_group_info: preset(owner) }] }],
        },
        petCaptureResults: { ['history:' + id(2, 5, owner)]: { guid: id(2, 5, owner), ownerId: owner } },
        journey: { observed: JSON.stringify([1, id(1, 101003, owner), '0']) },
        showcase: { Cover: `2_${owner}_1700000000` },
        // Enemies, vehicles and mails only look alike.
        enemy: id(3, 1, 7),
        mail: [{ guid: id(64, 0, 7), count: 7 }],
        activities: {
            60001: {
                growup: { guid: run(owner, 3) },
                growupPermanent: { endings: { [run(owner, 3)]: { run_guid: run(owner, 3) } } },
                growupRuntime: { reconciled: run(owner, 3) },
                time: '1800000000000',
            },
        },
    })
    const source = sample(7)
    assert.deepEqual(copyPlayerState(protocol, source, 7, 1234), sample(1234))
    assert.deepEqual(source, sample(7), 'the source stays as it was')
})
