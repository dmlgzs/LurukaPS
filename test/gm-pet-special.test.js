import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-pet-special-'))
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(directory, 'rewards.jsonl')
const [{ configuration }, { Tables, seedPlayer }, { startServer }, { connectObtClient }, { ErrorCode }, appearance] =
    await Promise.all([
        import('../src/config.js'),
        import('../src/player.js'),
        import('../src/server.js'),
        import('./helpers/obt-tcp-client.js'),
        import('../src/error-codes.js'),
        import('../src/gm-pet-appearance.js'),
    ])
const key = 'pet-special-test-only-management-key-2026'
async function fixture(database) {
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
    const origin = `http://127.0.0.1:${server.admin.server.address().port}`
    const login = await fetch(origin + '/api/admin/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ key }),
    })
    const cookie = login.headers.get('set-cookie').split(';')[0],
        csrf = (await login.json()).csrf
    const request = async (route, body) => {
        const response = await fetch(origin + '/api/admin/' + route, {
            method: body ? 'POST' : 'GET',
            headers: { origin, cookie, 'content-type': 'application/json', 'x-csrf-token': csrf, connection: 'close' },
            ...(body ? { body: JSON.stringify(body) } : {}),
        })
        return { status: response.status, data: await response.json() }
    }
    const id = server.store.login('pet-special-test', (id, open) =>
        seedPlayer(server.game.tables, id, open, { mode: 'normal' }),
    ).id
    return {
        server,
        origin,
        id,
        request,
        execute: (args, online = false, requestId = randomUUID()) =>
            request('execute', {
                playerId: id,
                command: 'give',
                args: args.map(String),
                expectedOnline: online,
                requestId,
            }),
    }
}

test('GM special enum uses current model and palette pools, including combined types and unsupported variants', () => {
    const tables = new Tables(configuration().tables)
    assert(appearance.gmPetAppearanceOptions(tables, 500023).every((row) => row.enabled))
    for (let type = 0; type <= 5; type++) {
        const pet = { config_id: 500023 }
        appearance.applyGMPetAppearance(tables, pet, appearance.parseGMPetSpecial(String(type)), () => 0)
        assert.equal(pet.special, type)
        assert.equal(pet.color, [1, 3].includes(type) ? 1 : 0)
        assert.equal(pet.colorful, [4, 5].includes(type) ? 1001 : 0)
    }
    const options = appearance.gmPetAppearanceOptions(tables, 500609)
    assert.equal(options.find((row) => row.id === 1).enabled, false)
    assert.equal(options.find((row) => row.id === 3).enabled, false)
    assert.equal(options.find((row) => row.id === 2).enabled, true)
    assert.equal(appearance.parseGMPetSpecial('星彩').id, 4)
    assert.throws(
        () => appearance.parseGMPetSpecial('6'),
        (error) => error.code === ErrorCode.InvalidArgument,
    )
})

test('offline selected special persists and syncs on login; online and native GM honor flags, retries and rollback', async () => {
    const database = path.join(directory, 'players.sqlite')
    let f = await fixture(database),
        client
    try {
        assert.equal((await fetch(f.origin + '/api/admin/pet-appearances?id=500023')).status, 401)
        const metadata = await f.request('pet-appearances?id=500609')
        assert.equal(metadata.status, 200)
        assert.equal(metadata.data.items.find((row) => row.id === 1).enabled, false)
        const requestId = randomUUID(),
            result = await f.execute([5, 500023, 2, '星彩'], false, requestId)
        assert.equal(result.status, 200, JSON.stringify(result.data))
        assert.equal(result.data.sync, 'next-login')
        assert.equal((await f.execute([5, 500023, 2, '星彩'], false, requestId)).data.repeated, true)
        assert.equal((await f.execute([5, 500023, 2, '闪光'], false, requestId)).status, 409)
        const saved = f.server.store.load(f.id).state,
            pets = saved.pets
        assert.equal(pets.length, 2)
        assert(
            pets.every(
                (p) =>
                    p.special === 4 &&
                    p.color === 0 &&
                    f.server.game.tables.get('pet_color').some((r) => r.starcolorId === p.colorful),
            ),
        )
        for (const [args, code] of [
            [[5, 500609, 1, 1], ErrorCode.FunctionClosed],
            [[5, 500023, 1000000, 4], ErrorCode.BagPetFullForAdd],
            [[3, 300000, 1, 2], ErrorCode.InvalidArgument],
        ]) {
            const failure = await f.execute(args)
            assert.equal(failure.status, 400)
            assert.equal(failure.data.gameErrorCode, code)
            assert.deepEqual(f.server.store.load(f.id).state, saved)
        }
        await f.server.close()
        f = await fixture(database)
        client = await connectObtClient(f.server)
        await client.login('pet-special-test')
        const syncs = () =>
            client.trace
                .filter((p) => p.id === f.server.protocol.byName.get('CSProtoPetInfoSync').id)
                .flatMap(
                    (p) =>
                        f.server.protocol.decode(f.server.protocol.byId.get(p.id).rsp, p.payload).pet_infos?.pets ?? [],
                )
        for (const pet of pets)
            assert(syncs().some((p) => p.guid === pet.guid && p.special === 4 && p.colorful === pet.colorful))
        const online = await f.execute([5, 500023, 1, 3], true)
        assert.equal(online.status, 200, JSON.stringify(online.data))
        assert.equal(online.data.sync, 'enqueued')
        await client.barrier()
        const created = f.server.store.load(f.id).state.pets.at(-1)
        assert.equal(created.special, 3)
        assert.equal(created.color, 1)
        assert.equal(created.colorful, 0)
        assert(syncs().some((p) => p.guid === created.guid && p.special === 3 && p.color === 1))
        const native = await client.call('GMCommand', {
            command: Buffer.from('give 5 500023 1 闪光').toString('base64'),
        })
        assert.equal(native.frame.error, 0)
        const flash = f.server.store.load(f.id).state.pets.at(-1)
        assert.equal(flash.special, 2)
        assert.equal(flash.color, 0)
        assert.equal(flash.colorful, 0)
        for (const pet of pets)
            assert.equal(f.server.store.load(f.id).state.pets.find((p) => p.guid === pet.guid).special, 4)
    } finally {
        await client?.close()
        await f.server.close()
    }
})
