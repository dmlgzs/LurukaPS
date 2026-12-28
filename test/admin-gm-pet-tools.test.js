import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-gm-pet-tools-'))
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'reward-source.jsonl')
const sourceGenerationFile = fileURLToPath(new URL('../configs/pet-generation.json', import.meta.url))
const generationFile = path.join(artifacts, 'pet-generation.json')
fs.copyFileSync(sourceGenerationFile, generationFile)
process.env.LURUKAPS_PET_GENERATION_FILE = generationFile
const [{ configuration }, { startServer }, { seedPlayer }, { connectObtClient }, { petEditFields, applyPetEdits }] =
    await Promise.all([
        import('../src/config.js'),
        import('../src/server.js'),
        import('../src/player.js'),
        import('./helpers/obt-tcp-client.js'),
        import('../src/admin-pets.js'),
    ])
const key = 'test-only-gm-pet-tools-administrator-key'

async function fixture({ gmEnabled = true } = {}) {
    const database = path.join(artifacts, `pet-tools-${randomUUID()}.sqlite`)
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
            gmEnabled,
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
    const request = async (route, body) => {
        const response = await fetch(origin + '/api/admin/' + route, {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
                origin,
                cookie,
                'x-csrf-token': csrf,
                'content-type': 'application/json',
                connection: 'close',
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json() }
    }
    const id = server.store.login('pet-tools-player', (id, open) =>
        seedPlayer(server.game.tables, id, open, { mode: 'normal' }),
    ).id
    const grant = (type, config, count = 1) =>
        server.admin.gm.execute({
            playerId: id,
            command: 'give',
            args: [type, config, count].map(String),
            expectedOnline: false,
            requestId: randomUUID(),
        })
    return { server, database, id, request, grant }
}

test('pet generation settings load, validate, persist atomically and reject stale revisions', async () => {
    const original = fs.readFileSync(generationFile, 'utf8')
    let f
    try {
        f = await fixture()
        const current = await f.request('pet-generation')
        assert.equal(current.status, 200)
        assert.equal(typeof current.data.revision, 'number')
        assert.equal(fs.readFileSync(generationFile, 'utf8'), original)

        const invalid = { ...current.data, weights: [10000, 0, 0, 0, 0, 1] }
        assert.equal((await f.request('pet-generation', invalid)).status, 400)
        assert.equal(fs.readFileSync(generationFile, 'utf8'), original)

        const next = {
            ...current.data,
            wild: !current.data.wild,
            hatch: !current.data.hatch,
            weights: [10000, 0, 0, 0, 0, 0],
            aptitude: 1,
            geneCount: 0,
            geneQuality: 0,
            scoreRolls: 1,
        }
        const saved = await f.request('pet-generation', next)
        assert.equal(saved.status, 200, JSON.stringify(saved.data))
        assert.equal(saved.data.revision, current.data.revision + 1)
        assert.equal(saved.data.wild, next.wild)
        assert.deepEqual(saved.data.weights, next.weights)
        assert.deepEqual(JSON.parse(fs.readFileSync(generationFile, 'utf8')), saved.data)
        assert.deepEqual((await f.request('pet-generation')).data, saved.data)
        assert.equal((await f.request('pet-generation', next)).status, 409)
    } finally {
        await f?.server.close()
        fs.writeFileSync(generationFile, original)
    }
})

test('pet generation save respects the GM switch without changing the saved file', async () => {
    const original = fs.readFileSync(generationFile, 'utf8')
    let f
    try {
        f = await fixture({ gmEnabled: false })
        const current = await f.request('pet-generation')
        assert.equal(current.status, 200)
        assert.equal((await f.request('pet-generation', { ...current.data, wild: !current.data.wild })).status, 403)
        assert.equal(fs.readFileSync(generationFile, 'utf8'), original)
    } finally {
        await f?.server.close()
    }
})

test('pet attribute editor saves with an automatic backup and rolls the whole save back', async () => {
    const f = await fixture()
    let client
    try {
        assert.equal(f.grant(5, 500023).status, 200)
        const listed = await f.request(`players/${f.id}/assets?kind=pets`)
        assert.equal(listed.status, 200, JSON.stringify(listed.data))
        const key = listed.data.items[0].key
        const detail = await f.request(`players/${f.id}/assets?kind=pets&key=${encodeURIComponent(key)}`)
        assert.equal(detail.status, 200, JSON.stringify(detail.data))
        const fields = new Map(detail.data.item.fields.map((field) => [field.key, field]))
        assert.equal(fields.get('satiety')?.max, 100)
        assert(fields.has('laborGrade5'), 'expected editable labor grade for pet 500023')
        assert(fields.has('laborGrade9'), 'expected editable labor grade for pet 500023')

        const backupDir = path.join(path.dirname(f.database), 'pet-backups', String(f.id))
        const stale = await f.request(`players/${f.id}/pet-save`, {
            version: 'stale-version',
            operation: { kind: 'pets', key, action: 'update', changes: { satiety: 80 } },
        })
        assert.equal(stale.status, 409)
        assert(!fs.existsSync(backupDir) || fs.readdirSync(backupDir).length === 0)
        assert.equal((await f.request(`players/${f.id}/pet-backup`)).data.exportedAt, null)

        f.server.store.transact(
            f.id,
            0,
            (state) => {
                state.pets[0].labor_infos.find((row) => row.labor_id === 5).labor_exp = 99
            },
            { defer: true },
        )
        const edited = structuredClone(f.server.store.load(f.id).state)
        const currentDetail = await f.request(`players/${f.id}/assets?kind=pets&key=${encodeURIComponent(key)}`)
        assert.equal(currentDetail.status, 200)
        const save = await f.request(`players/${f.id}/pet-save`, {
            version: currentDetail.data.version,
            operation: {
                kind: 'pets',
                key,
                action: 'update',
                changes: { satiety: fields.get('satiety').max, laborGrade5: 10 },
            },
        })
        assert.equal(save.status, 200, JSON.stringify(save.data))
        assert.equal(save.data.persisted, true)
        const saved = f.server.store.load(f.id).state.pets[0]
        assert.equal(saved.satiety_val, 100)
        const job = saved.labor_infos.find((row) => row.labor_id === 5)
        assert.equal(job.labor_grade, 10)
        assert.equal(job.labor_exp, 0)
        assert.equal(saved.labor_infos.find((row) => row.labor_id === 9).labor_grade, 15)

        const backups = fs.readdirSync(backupDir).filter((name) => /^edit-[0-9]{13}-[a-f0-9]{16}[.]json$/.test(name))
        assert.equal(backups.length, 1)
        const file = path.join(backupDir, backups[0])
        const backup = JSON.parse(fs.readFileSync(file, 'utf8'))
        assert.equal(backup.state.pets[0].satiety_val, 60)
        assert.equal(backup.state.pets[0].labor_infos.find((row) => row.labor_id === 5).labor_exp, 99)
        const info = await f.request(`players/${f.id}/pet-backup`)
        assert.equal(info.status, 200)
        assert.equal(info.data.checksum, backup.checksum)
        assert(info.data.exportedAt)

        const rollback = await f.request(`players/${f.id}/pet-rollback`, {
            version: info.data.version,
            checksum: info.data.checksum,
        })
        assert.equal(rollback.status, 200, JSON.stringify(rollback.data))
        assert.equal(rollback.data.persisted, true)
        assert.equal(f.server.store.load(f.id).state.pets[0].satiety_val, edited.pets[0].satiety_val)
        assert.equal(
            f.server.store.load(f.id).state.pets[0].labor_infos.find((row) => row.labor_id === 5).labor_exp,
            99,
        )
        assert.equal(
            f.server.store.load(f.id).state.pets[0].labor_infos.find((row) => row.labor_id === 5).labor_grade,
            15,
        )
        assert(fs.readdirSync(backupDir).some((name) => /^recovery-[0-9]{13}-[a-f0-9]{16}[.]json$/.test(name)))
        assert.equal((await f.request(`players/${f.id}/pet-backup`)).data.checksum, info.data.checksum)
        assert.equal(
            (
                await f.request(`players/${f.id}/pet-rollback`, {
                    version: info.data.version,
                    checksum: info.data.checksum,
                })
            ).status,
            409,
        )

        client = await connectObtClient(f.server)
        await client.login('pet-tools-player')
        const onlineDetail = await f.request(`players/${f.id}/assets?kind=pets&key=${encodeURIComponent(key)}`)
        assert.equal(onlineDetail.data.online, true)
        const onlineSave = await f.request(`players/${f.id}/pet-save`, {
            version: onlineDetail.data.version,
            operation: { kind: 'pets', key, action: 'update', changes: { satiety: 90 } },
        })
        assert.equal(onlineSave.status, 409)
        assert.equal(f.server.store.load(f.id).state.pets[0].satiety_val, edited.pets[0].satiety_val)
        assert.deepEqual(f.server.store.load(f.id).state.pets[0], edited.pets[0])
    } finally {
        await client?.close()
        await f.server.close()
    }
})

test('satiety and labor fields disappear and reject changes while the pet is working at home', () => {
    const state = {
        home: { productionWork: { pets: { 'pet-guid': { job: 1 } } } },
        petSatietyBalances: { pets: { 'pet-guid': { balance: 1, lastWire: 1 } } },
    }
    const pet = {
        guid: 'pet-guid',
        config_id: 500023,
        satiety_val: 60,
        labor_infos: [{ labor_id: 5, labor_grade: 10, upper_labor_grade: 20, labor_exp: 20 }],
    }
    const tables = {
        find(name, id) {
            if (name === 'pet_home_talent' && id === pet.config_id) return { satietyScore: 100 }
            if (name === 'home_labor_type' && id === 5) return { name: '耕作' }
            if (name === 'home_labor_efficiency') return { id }
            return null
        },
        get() {
            return []
        },
    }
    const added = []
    const add = (field, value) => added.push([field, value])
    petEditFields(tables, pet, add, state)
    assert(!added.some(([field]) => field.key === 'satiety' || field.key.startsWith('laborGrade')))
    assert.throws(() => applyPetEdits(tables, state, pet, { satiety: 100, laborGrade5: 12 }, [], undefined), /生产记录/)
    assert.equal(pet.satiety_val, 60)
    assert.equal(pet.labor_infos[0].labor_grade, 10)
    assert.equal(pet.labor_infos[0].labor_exp, 20)
})
