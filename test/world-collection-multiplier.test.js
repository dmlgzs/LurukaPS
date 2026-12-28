import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-world-collection-multiplier-'))
const settingsFile = path.join(artifacts, 'world-collection-multiplier.json')
// Keep tests deterministic even when the live GM page has enabled either switch.
fs.writeFileSync(
    settingsFile,
    JSON.stringify(
        {
            revision: 1,
            enabled: false,
            multiplier: 10,
            dungeonChestEnabled: false,
            dungeonChestMultiplier: 10,
        },
        null,
        4,
    ) + '\n',
)
process.env.LURUKAPS_WORLD_COLLECTION_MULTIPLIER_FILE = settingsFile
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'reward-source.jsonl')

const [
    { configuration },
    { petModelFixture },
    { qualifyCurrentCombatWorld },
    { startServer },
    {
        worldCollectionMultiplier,
        checkedWorldCollectionMultiplier,
        scaleMaterialRewards,
        scaleDungeonChestRewards,
        activeDungeonChestRewardMultiplier,
        activeHatchSpeedMultiplier,
        accelerateHatchSeconds,
    },
    { materialServerFixture },
    { hatchSeconds },
    {
        setup: setupHatch,
        station: stationHatch,
        jobs: hatchJobs,
        start: startHatch,
        cfg: hatchCfg,
        tables: hatchTables,
    },
    { grantRewards },
    { homeTimersSleeping },
] = await Promise.all([
    import('../src/config.js'),
    import('./pet-model-fixture.js'),
    import('./combat-normal-current-fixture.js'),
    import('../src/server.js'),
    import('../src/world-collection-multiplier-settings.js'),
    import('./material-blueprint-current-fixture.js'),
    import('../src/hatching-time.js'),
    import('./hatching-workers-fixture.js'),
    import('../src/rewards.js'),
    import('../src/home-deadlines.js'),
])

function setMultiplier(enabled, multiplier) {
    return worldCollectionMultiplier.save({ ...worldCollectionMultiplier.get(), enabled, multiplier })
}

function setDungeonChest(enabled, multiplier) {
    return worldCollectionMultiplier.save({
        ...worldCollectionMultiplier.get(),
        dungeonChestEnabled: enabled,
        dungeonChestMultiplier: multiplier,
    })
}

function setHatchSpeed(enabled, multiplier) {
    return worldCollectionMultiplier.save({
        ...worldCollectionMultiplier.get(),
        hatchSpeedEnabled: enabled,
        hatchSpeedMultiplier: multiplier,
    })
}

async function adminFixture(gmEnabled = true) {
    const key = 'test-only-world-collection-multiplier-admin-key'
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
            gmEnabled,
            entryWorldChatNoticeDelayMs: 3600000,
        },
        { info() {}, warn() {} },
    )
    const origin = `http://127.0.0.1:${server.admin.server.address().port}`
    const login = await fetch(`${origin}/api/admin/login`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ key }),
    })
    const cookie = login.headers.get('set-cookie').split(';')[0],
        csrf = (await login.json()).csrf
    const request = async (route, body) => {
        const response = await fetch(`${origin}/api/admin/${route}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { origin, cookie, 'x-csrf-token': csrf, 'content-type': 'application/json', connection: 'close' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        return { status: response.status, data: await response.json() }
    }
    return { server, request }
}

test('settings API validates values, persists revisions atomically and respects the GM switch', async () => {
    const f = await adminFixture()
    try {
        const original = fs.readFileSync(settingsFile, 'utf8'),
            current = await f.request('world-collection-multiplier')
        assert.equal(current.status, 200)
        assert.equal(typeof current.data.revision, 'number')
        assert.equal(fs.readFileSync(settingsFile, 'utf8'), original)
        for (const invalid of [
            { ...current.data, multiplier: 0 },
            { ...current.data, multiplier: 21 },
            { ...current.data, multiplier: 1.5 },
            { ...current.data, enabled: 'yes' },
            { ...current.data, dungeonChestEnabled: 'yes' },
            { ...current.data, dungeonChestMultiplier: 1 },
            { ...current.data, dungeonChestMultiplier: 5 },
            { ...current.data, dungeonChestMultiplier: 10.5 },
            { ...current.data, hatchSpeedEnabled: 'yes' },
            { ...current.data, hatchSpeedEnabled: 1 },
            { ...current.data, hatchSpeedMultiplier: 1 },
            { ...current.data, hatchSpeedMultiplier: 5 },
            { ...current.data, hatchSpeedMultiplier: 10.5 },
            { ...current.data, hatchSpeedMultiplier: null },
            { ...current.data, extra: true },
        ]) {
            assert.equal((await f.request('world-collection-multiplier', invalid)).status, 400)
            assert.equal(fs.readFileSync(settingsFile, 'utf8'), original)
        }
        const next = { ...current.data, enabled: true, multiplier: 20 },
            saved = await f.request('world-collection-multiplier', next)
        assert.equal(saved.status, 200, JSON.stringify(saved.data))
        assert.equal(saved.data.revision, current.data.revision + 1)
        assert.equal(saved.data.enabled, true)
        assert.equal(saved.data.multiplier, 20)
        assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), saved.data)
        assert.deepEqual((await f.request('world-collection-multiplier')).data, saved.data)
        assert.equal((await f.request('world-collection-multiplier', next)).status, 409)

        const off = await f.request('world-collection-multiplier', {
            ...saved.data,
            enabled: false,
        })
        assert.equal(off.status, 200)
        assert.equal(off.data.enabled, false)
        assert.equal(off.data.multiplier, 20)
        assert.equal(off.data.dungeonChestEnabled, false)
        assert.equal(off.data.dungeonChestMultiplier, 10)

        const chestOn = await f.request('world-collection-multiplier', {
            ...off.data,
            dungeonChestEnabled: true,
            dungeonChestMultiplier: 20,
        })
        assert.equal(chestOn.status, 200, JSON.stringify(chestOn.data))
        assert.equal(chestOn.data.revision, off.data.revision + 1)
        assert.equal(chestOn.data.enabled, false)
        assert.equal(chestOn.data.multiplier, 20)
        assert.equal(chestOn.data.dungeonChestEnabled, true)
        assert.equal(chestOn.data.dungeonChestMultiplier, 20)
        assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), chestOn.data)
        assert.deepEqual((await f.request('world-collection-multiplier')).data, chestOn.data)

        const chestOff = await f.request('world-collection-multiplier', {
            ...chestOn.data,
            dungeonChestEnabled: false,
        })
        assert.equal(chestOff.status, 200)
        assert.equal(chestOff.data.enabled, false)
        assert.equal(chestOff.data.multiplier, 20)
        assert.equal(chestOff.data.dungeonChestEnabled, false)
        assert.equal(chestOff.data.dungeonChestMultiplier, 20)

        const hatchOn = await f.request('world-collection-multiplier', {
            ...chestOff.data,
            hatchSpeedEnabled: true,
            hatchSpeedMultiplier: 20,
        })
        assert.equal(hatchOn.status, 200, JSON.stringify(hatchOn.data))
        assert.equal(hatchOn.data.revision, chestOff.data.revision + 1)
        assert.equal(hatchOn.data.enabled, false)
        assert.equal(hatchOn.data.multiplier, 20)
        assert.equal(hatchOn.data.dungeonChestEnabled, false)
        assert.equal(hatchOn.data.dungeonChestMultiplier, 20)
        assert.equal(hatchOn.data.hatchSpeedEnabled, true)
        assert.equal(hatchOn.data.hatchSpeedMultiplier, 20)
        assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), hatchOn.data)
        assert.deepEqual((await f.request('world-collection-multiplier')).data, hatchOn.data)

        const hatchOff = await f.request('world-collection-multiplier', {
            ...hatchOn.data,
            hatchSpeedEnabled: false,
        })
        assert.equal(hatchOff.status, 200)
        assert.equal(hatchOff.data.enabled, false)
        assert.equal(hatchOff.data.dungeonChestEnabled, false)
        assert.equal(hatchOff.data.hatchSpeedEnabled, false)
        assert.equal(hatchOff.data.hatchSpeedMultiplier, 20)
    } finally {
        await f.server.close()
    }
    const disabled = await adminFixture(false)
    try {
        const current = (await disabled.request('world-collection-multiplier')).data
        assert.equal((await disabled.request('world-collection-multiplier', { ...current, enabled: true })).status, 403)
        assert.equal(
            (
                await disabled.request('world-collection-multiplier', {
                    ...current,
                    dungeonChestEnabled: true,
                    dungeonChestMultiplier: 20,
                })
            ).status,
            403,
        )
        assert.equal(
            (
                await disabled.request('world-collection-multiplier', {
                    ...current,
                    hatchSpeedEnabled: true,
                    hatchSpeedMultiplier: 20,
                })
            ).status,
            403,
        )
    } finally {
        await disabled.server.close()
    }
})

test('reward scaling multiplies materials, seeds and currencies but not home experience or other kinds', () => {
    const rewards = [
            { itemtype: 3, itemid: 306000, itemnum: 2 },
            { itemtype: 3, itemid: 310901, itemnum: 1 },
            { itemtype: 10, itemid: 2, itemnum: 5 },
            { itemtype: 10, itemid: 103, itemnum: 3 },
            { itemtype: 10, itemid: 1003, itemnum: 6 },
            { itemtype: 5, itemid: 500023, itemnum: 1 },
            { itemtype: 14, itemid: 20101001, itemnum: 1 },
        ],
        original = structuredClone(rewards)
    assert.equal(scaleMaterialRewards(rewards, 1), rewards)
    assert.deepEqual(scaleMaterialRewards(rewards, 10), [
        { itemtype: 3, itemid: 306000, itemnum: 20 },
        { itemtype: 3, itemid: 310901, itemnum: 10 },
        { itemtype: 10, itemid: 2, itemnum: 50 },
        { itemtype: 10, itemid: 103, itemnum: 30 },
        { itemtype: 10, itemid: 1003, itemnum: 6 },
        { itemtype: 5, itemid: 500023, itemnum: 1 },
        { itemtype: 14, itemid: 20101001, itemnum: 1 },
    ])
    assert.deepEqual(rewards, original)
})

test('dungeon chest settings default safely and reward scaling only changes stackable quantities', () => {
    assert.deepEqual(checkedWorldCollectionMultiplier({ revision: 2, enabled: true, multiplier: 10 }), {
        revision: 2,
        enabled: true,
        multiplier: 10,
        dungeonChestEnabled: false,
        dungeonChestMultiplier: 10,
        hatchSpeedEnabled: false,
        hatchSpeedMultiplier: 10,
    })
    for (const invalid of [
        { dungeonChestEnabled: 'yes' },
        { dungeonChestEnabled: 1 },
        { dungeonChestMultiplier: 1 },
        { dungeonChestMultiplier: 5 },
        { dungeonChestMultiplier: 10.5 },
        { dungeonChestMultiplier: null },
    ])
        assert.throws(() =>
            checkedWorldCollectionMultiplier({
                revision: 2,
                enabled: true,
                multiplier: 10,
                dungeonChestEnabled: false,
                dungeonChestMultiplier: 10,
                ...invalid,
            }),
        )

    const rewards = [
            { itemtype: 3, itemid: 1530001, itemnum: 2 },
            { itemtype: 10, itemid: 2, itemnum: 5 },
            { itemtype: 33, itemid: 50016, itemnum: 2 },
            { itemtype: 5, itemid: 500023, itemnum: 1 },
            { itemtype: 1, itemid: 100001, itemnum: 1 },
            { itemtype: 17, itemid: 1, itemnum: 1 },
        ],
        original = structuredClone(rewards)
    assert.equal(scaleDungeonChestRewards(rewards, 1), rewards)
    assert.deepEqual(scaleDungeonChestRewards(rewards, 10), [
        { itemtype: 3, itemid: 1530001, itemnum: 20 },
        { itemtype: 10, itemid: 2, itemnum: 50 },
        { itemtype: 33, itemid: 50016, itemnum: 20 },
        rewards[3],
        rewards[4],
        rewards[5],
    ])
    assert.deepEqual(
        scaleDungeonChestRewards(rewards, 20)
            .slice(0, 3)
            .map((row) => row.itemnum),
        [40, 100, 40],
    )
    assert.deepEqual(rewards, original)
    assert.equal(
        scaleDungeonChestRewards([{ itemtype: 3, itemid: 1530001, itemnum: 0xffffffff }], 20)[0].itemnum,
        0xffffffff,
    )
    setDungeonChest(false, 10)
    assert.equal(activeDungeonChestRewardMultiplier(), 1)
    setDungeonChest(true, 20)
    assert.equal(activeDungeonChestRewardMultiplier(), 20)
    setDungeonChest(false, 10)
    assert.equal(activeDungeonChestRewardMultiplier(), 1)
})

test('hatch speed settings default safely, accept only 10x/20x and scale durations by ceiling', () => {
    assert.equal(activeHatchSpeedMultiplier(), 1)
    assert.equal(accelerateHatchSeconds(601, 1), 601)
    assert.equal(accelerateHatchSeconds(601, 10), 61)
    assert.equal(accelerateHatchSeconds(601, 20), 31)
    assert.equal(accelerateHatchSeconds(3, 10), 1)
    assert.equal(accelerateHatchSeconds(1, 20), 1)
    for (const seconds of [0, -1, 1.5, NaN]) assert.throws(() => accelerateHatchSeconds(seconds, 10))
    setHatchSpeed(false, 10)
    assert.equal(activeHatchSpeedMultiplier(), 1)
    setHatchSpeed(true, 10)
    assert.equal(activeHatchSpeedMultiplier(), 10)
    setHatchSpeed(true, 20)
    assert.equal(activeHatchSpeedMultiplier(), 20)
    setHatchSpeed(false, 20)
    assert.equal(activeHatchSpeedMultiplier(), 1)
})

test('hatch speed shortens real hatchSeconds and retimes an in-progress managed egg immediately', () => {
    const f = setupHatch()
    try {
        f.game.productionWorkPolicy = hatchCfg.productionWorkPolicy
        setHatchSpeed(false, 10)
        const state = f.state(),
            build = state.home.builds.find((row) => row.guid === 18),
            egg = hatchTables.find('pet_egg', 40003007),
            normal = hatchSeconds(hatchTables, state, build, egg)
        assert(normal > 1)
        setHatchSpeed(true, 10)
        const ten = hatchSeconds(hatchTables, f.state(), build, egg)
        assert.equal(ten, Math.ceil(normal / 10))
        setHatchSpeed(true, 20)
        assert.equal(hatchSeconds(hatchTables, f.state(), build, egg), Math.ceil(normal / 20))
        setHatchSpeed(false, 20)
        assert.equal(hatchSeconds(hatchTables, f.state(), build, egg), normal)

        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(hatchTables, state, [{ itemtype: 3, itemid: 1000001, itemnum: 2 }]),
        )
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        startHatch(f)
        const original = hatchJobs(f)[0]
        assert.equal(original.seconds, normal)
        const poolBefore = f.state().pets.length
        setHatchSpeed(true, 10)
        f.advance(0)
        assert.equal(hatchJobs(f)[0].seconds, ten)
        assert.equal(f.state().home.productionWork.jobs[original.workEpoch].seconds, ten)
        f.advance(ten - 1)
        assert.equal(hatchJobs(f)[0].workCompleted, 0)
        f.advance(1)
        assert.equal(hatchJobs(f)[0].workCompleted, 1)
        f.call('ProductFinish', { guid: 18, product_guids: [original.guid] })
        assert.equal(f.state().pets.length, poolBefore + 1)
    } finally {
        setHatchSpeed(false, 10)
        f.close()
    }
})

test('turning hatch speed off restores the original rate for an in-progress egg without losing progress', () => {
    const f = setupHatch()
    try {
        f.game.productionWorkPolicy = hatchCfg.productionWorkPolicy
        const state = f.state(),
            build = state.home.builds.find((row) => row.guid === 18),
            egg = hatchTables.find('pet_egg', 40003007),
            normal = hatchSeconds(hatchTables, state, build, egg)
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(hatchTables, state, [{ itemtype: 3, itemid: 1000001, itemnum: 2 }]),
        )
        setHatchSpeed(true, 20)
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        startHatch(f)
        const job = hatchJobs(f)[0],
            entry = () => f.state().home.productionWork.jobs[job.workEpoch]
        assert.equal(job.seconds, Math.ceil(normal / 20))
        assert.equal(job.hatchSpeedMultiplier, 20)
        assert.equal(entry().seconds, Math.ceil(normal / 20))
        f.advance(7)
        assert.equal(job.hatchSpeedMultiplier, 20)
        assert.equal(entry().seconds, Math.ceil(normal / 20))
        setHatchSpeed(false, 20)
        f.advance(0)
        assert.equal(hatchJobs(f)[0].seconds, normal)
        assert.equal(entry().seconds, normal)
        const applied = Number(entry().progress.n) / Number(entry().progress.d),
            expected = 7 / Math.ceil(normal / 20)
        assert(Math.abs(applied - expected) < 1e-9, JSON.stringify({ applied, expected }))
        assert.equal(hatchJobs(f)[0].workCompleted, 0)
    } finally {
        setHatchSpeed(false, 10)
        f.close()
    }
})

test('turning hatch speed off preserves applied progress with a stationed worker', () => {
    const f = setupHatch()
    try {
        f.game.productionWorkPolicy = hatchCfg.productionWorkPolicy
        setHatchSpeed(false, 10)
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(hatchTables, state, [{ itemtype: 3, itemid: 1000001, itemnum: 2 }]),
        )
        stationHatch(f)
        const state = f.state(),
            build = state.home.builds.find((row) => row.guid === 18),
            egg = hatchTables.find('pet_egg', 40003007),
            normal = hatchSeconds(hatchTables, state, build, egg)
        assert(normal > 1)
        setHatchSpeed(true, 20)
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        startHatch(f)
        const job = hatchJobs(f)[0],
            entry = () => f.state().home.productionWork.jobs[job.workEpoch],
            fast = Math.ceil(normal / 20)
        assert.equal(job.seconds, fast)
        assert.equal(job.hatchSpeedMultiplier, 20)
        f.advance(7)
        setHatchSpeed(false, 20)
        f.advance(0)
        assert.equal(entry().seconds, normal)
        assert.equal(hatchJobs(f)[0].hatchSpeedMultiplier, 1)
        const applied = Number(entry().progress.n) / Number(entry().progress.d)
        assert(Math.abs(applied - 7 / fast) < 1e-9, JSON.stringify({ applied, expected: 7 / fast }))
    } finally {
        setHatchSpeed(false, 10)
        f.close()
    }
})

test('changing hatch speed wakes a sleeping session before the old deadline', () => {
    const f = setupHatch()
    let now = 1800000000
    f.game.clock = () => now
    try {
        f.game.productionWorkPolicy = hatchCfg.productionWorkPolicy
        setHatchSpeed(false, 10)
        const state = f.state(),
            build = state.home.builds.find((row) => row.guid === 18),
            egg = hatchTables.find('pet_egg', 40003007),
            normal = hatchSeconds(hatchTables, state, build, egg)
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(hatchTables, state, [{ itemtype: 3, itemid: 1000001, itemnum: 2 }]),
        )
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        startHatch(f)
        const job = hatchJobs(f)[0],
            entry = () => f.state().home.productionWork.jobs[job.workEpoch],
            token = f.store.readCacheToken?.(f.session.id)
        f.game.tick(f.session.id, f.session)
        f.game.tick(f.session.id, f.session)
        assert(
            homeTimersSleeping(f.session, token, f.game.tables, f.game.productionWorkPolicy, now),
            'clean session tick schedules sleep',
        )
        setHatchSpeed(true, 10)
        now += 1
        f.game.tick(f.session.id, f.session)
        assert.equal(entry().seconds, Math.ceil(normal / 10))
        assert.equal(hatchJobs(f)[0].seconds, Math.ceil(normal / 10))
    } finally {
        setHatchSpeed(false, 10)
        f.close()
    }
})

test('changing hatch speed invalidates a calm household memo', () => {
    const f = setupHatch()
    try {
        f.game.productionWorkPolicy = hatchCfg.productionWorkPolicy
        setHatchSpeed(false, 10)
        const state = f.state(),
            build = state.home.builds.find((row) => row.guid === 18),
            egg = hatchTables.find('pet_egg', 40003007),
            normal = hatchSeconds(hatchTables, state, build, egg)
        f.store.transact(f.session.id, 0, (state) =>
            grantRewards(hatchTables, state, [{ itemtype: 3, itemid: 1000001, itemnum: 2 }]),
        )
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        startHatch(f)
        const job = hatchJobs(f)[0],
            entry = () => f.state().home.productionWork.jobs[job.workEpoch]
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        assert.equal(entry().seconds, normal)
        setHatchSpeed(true, 10)
        f.call('SetDefaultCatchCard', { catch_card_id: 1000001 })
        assert.equal(entry().seconds, Math.ceil(normal / 10))
    } finally {
        setHatchSpeed(false, 10)
        f.close()
    }
})

test('GM multiplier page exposes an independent hatch speed switch with only 10x and 20x options', () => {
    const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'),
        app = fs.readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
    assert.match(html, /id="hs-enabled" type="checkbox"/)
    assert.match(html, /id="hs-preview"/)
    const select = /<select id="hs-multiplier">([\s\S]*?)<\/select>/.exec(html)
    assert(select, 'hatch speed select is present')
    assert.deepEqual(
        [...select[1].matchAll(/<option value="(\d+)"/g)].map((match) => match[1]),
        ['10', '20'],
    )
    for (const token of ['hatchSpeedEnabled', 'hatchSpeedMultiplier', '#hs-enabled', '#hs-multiplier', '#hs-preview'])
        assert(app.includes(token), `app.js includes ${token}`)
})

function mappedFixture(name) {
    const f = petModelFixture(name)
    f.store.transact(f.session.id, 1800000000, (state) => qualifyCurrentCombatWorld(f.tables, state))
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    const manager = f.state().player.group_mgrs.find((row) => row.type === 1),
        hero = manager.groups.find((row) => row.id === manager.cur_group).control,
        approach = (row) => {
            const [x, y, z] = row.position.split('|').map((value) => Math.round(Number(value) * 100))
            f.call('StateUpdate', {
                move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
            })
        },
        ack = (packets) => {
            const entry = f.protocol.byName.get('CSProtoWorldObjInteract'),
                packet = packets.find((row) => row.id === entry.id)
            assert(packet)
            return f.protocol.decode(entry.rsp, packet.payload).objs[0]
        }
    return { f, approach, ack }
}

function materialAmounts(rewards) {
    return rewards
        .filter((row) => row.itemtype === 3)
        .map((row) => [row.itemid, row.itemnum])
        .sort((a, b) => a[0] - b[0])
}

test('real wild material collection scales at 10x and 20x, stays one completion, and never scales chests', () => {
    const results = new Map()
    for (const [enabled, multiplier] of [
        [false, 10],
        [true, 10],
        [true, 20],
    ]) {
        setMultiplier(enabled, multiplier)
        const { f, approach, ack } = mappedFixture(`wild-multiplier-${enabled}-${multiplier}`)
        try {
            const row = f.tables
                .get('worldmap_100')
                .find(
                    (entry) => entry.spawnerId === 11000 && !entry.appearCond && !entry.statusReward && !entry.isstory,
                )
            assert(row)
            approach(row)
            const before = structuredClone(f.state().player.sbag_infos.items),
                request = {
                    objs: [
                        {
                            obj: { obj_id: row.id, complete: true, state_data: { step: 1, complete: true } },
                            interact_type: 0,
                        },
                    ],
                },
                result = ack(f.call('WorldObjInteract', request))
            assert.equal(result.obj.complete, true)
            assert(result.rewards.rewards.some((reward) => reward.itemtype === 3))
            assert.deepEqual(f.state().worldMaterialCollectionProgress, { version: 1, count: 1, revision: 1 })
            for (const reward of result.rewards.rewards) {
                const prior = before.find((row) => row.itemid === reward.itemid)?.itemnum ?? 0,
                    after = f.state().player.sbag_infos.items.find((row) => row.itemid === reward.itemid)?.itemnum ?? 0
                assert.equal(after - prior, reward.itemnum)
            }
            results.set(`${enabled}-${multiplier}`, result.rewards.rewards)
            assert.equal(result.drop_ids.length, 1)
            const inventory = structuredClone(f.state().player.sbag_infos.items),
                count = f.state().worldMaterialCollectionProgress.count,
                retry = ack(f.call('WorldObjInteract', request))
            assert.deepEqual(retry.rewards.rewards, [])
            assert.deepEqual(f.state().player.sbag_infos.items, inventory)
            assert.equal(f.state().worldMaterialCollectionProgress.count, count)
        } finally {
            f.store.close()
        }
    }
    const base = materialAmounts(results.get('false-10')),
        ten = materialAmounts(results.get('true-10')),
        twenty = materialAmounts(results.get('true-20'))
    assert(base.length > 0)
    assert.deepEqual(
        ten,
        base.map(([id, amount]) => [id, amount * 10]),
    )
    assert.deepEqual(
        twenty,
        base.map(([id, amount]) => [id, amount * 20]),
    )

    for (const [enabled, multiplier] of [
        [false, 10],
        [true, 20],
    ]) {
        setMultiplier(enabled, multiplier)
        const { f, approach, ack } = mappedFixture(`wild-multiplier-chest-${enabled}-${multiplier}`)
        try {
            const row = f.tables.get('worldmap_100').find((entry) => entry.id === 300044)
            assert(row?.statusReward)
            approach(row)
            const result = ack(
                f.call('WorldObjInteract', {
                    objs: [
                        {
                            obj: { obj_id: row.id, complete: true, state_data: { step: 1, complete: true } },
                            interact_type: 0,
                        },
                    ],
                }),
            )
            assert(result.rewards.rewards.length >= 5)
            results.set(`chest-${enabled}-${multiplier}`, result.rewards.rewards)
        } finally {
            f.store.close()
        }
    }
    assert.deepEqual(results.get('chest-true-20'), results.get('chest-false-10'))
})

test('real elemental collection materials scale while drop selection and completion count remain unchanged', () => {
    const collectElemental = (enabled, multiplier) => {
        setMultiplier(enabled, multiplier)
        const f = petModelFixture(`elemental-collection-multiplier-${enabled}-${multiplier}`)
        try {
            f.store.transact(f.session.id, 1800000000, (state) => qualifyCurrentCombatWorld(f.tables, state))
            f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
            f.call('MapLoadFinish')
            const row = f.tables
                    .get('worldmap_100')
                    .find((entry) => entry.spawnerId === 11040 && !entry.appearCond && !entry.statusReward),
                manager = f.state().player.group_mgrs.find((group) => group.type === 1),
                hero = manager.groups.find((group) => group.id === manager.cur_group).control,
                [x, y, z] = row.position.split('|').map((value) => Math.round(Number(value) * 100))
            f.call('StateUpdate', {
                move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: { x, y, z }, angle: 0 } }] },
            })
            const packets = f.call('WorldObjInteract', {
                    objs: [
                        {
                            obj: { obj_id: row.id, complete: true },
                            interact_type: 2,
                            drop_type: 1,
                            element_id: 600002006,
                        },
                    ],
                }),
                entry = f.protocol.byName.get('CSProtoWorldObjInteract'),
                reply = f.protocol.decode(entry.rsp, packets.find((packet) => packet.id === entry.id).payload).objs[0]
            return {
                dropIds: reply.drop_ids,
                materials: materialAmounts(reply.rewards.rewards),
                progress: f.state().worldMaterialCollectionProgress.count,
            }
        } finally {
            f.store.close()
        }
    }
    const base = collectElemental(false, 10),
        ten = collectElemental(true, 10),
        twenty = collectElemental(true, 20)
    assert(base.materials.length > 0)
    assert.deepEqual(ten.dropIds, base.dropIds)
    assert.deepEqual(twenty.dropIds, base.dropIds)
    assert.deepEqual(
        ten.materials,
        base.materials.map(([id, amount]) => [id, amount * 10]),
    )
    assert.deepEqual(
        twenty.materials,
        base.materials.map(([id, amount]) => [id, amount * 20]),
    )
    assert.equal(base.progress, 1)
    assert.equal(ten.progress, 1)
    assert.equal(twenty.progress, 1)
})

function rewardQuantities(rewards) {
    return rewards.reduce((totals, reward) => {
        totals[reward.itemtype] = (totals[reward.itemtype] ?? 0) + reward.itemnum
        return totals
    }, {})
}

function totalPlayerExperience(f) {
    const basic = f.state().player.basic_info
    let total = basic.exp
    for (let level = 1; level < basic.lv; level++) total += f.tables.find('player_level', level).exp
    return total
}

test('real material dungeon chest rewards scale at 10x and 20x independently from wild collection', () => {
    const claimMaterialChest = (dungeonChestEnabled, dungeonChestMultiplier) => {
        worldCollectionMultiplier.save({
            ...worldCollectionMultiplier.get(),
            enabled: true,
            multiplier: 20,
            dungeonChestEnabled,
            dungeonChestMultiplier,
        })
        assert.equal(activeDungeonChestRewardMultiplier(), dungeonChestEnabled ? dungeonChestMultiplier : 1)
        const f = materialServerFixture('dungeon-chest-reward-multiplier')
        try {
            f.begin(30101)
            f.win()
            const beforeExperience = totalPlayerExperience(f),
                beforeStamina = f.stamina(),
                value = f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: f.chest().id, times: 1 })),
                rewards = value.reward.rewards
            assert(rewards.length > 0)
            assert.deepEqual(rewardQuantities(rewards), rewardQuantities(f.run().rewards))
            return {
                byType: rewardQuantities(rewards),
                byReward: new Map(rewards.map((reward) => [`${reward.itemtype}:${reward.itemid}`, reward.itemnum])),
                experienceGain: totalPlayerExperience(f) - beforeExperience,
                staminaSpent: beforeStamina - f.stamina(),
            }
        } finally {
            f.close()
        }
    }
    try {
        const baseline = claimMaterialChest(false, 10)
        assert.equal(activeDungeonChestRewardMultiplier(), 1, 'the wild 20x setting does not enable chest scaling')
        assert.equal(baseline.byType[10], 800)
        assert.equal(baseline.byType[15], 2)
        assert.equal(baseline.experienceGain, baseline.byReward.get('10:10'))
        assert(baseline.staminaSpent > 0)
        assert.deepEqual(
            ['4', '10', '11'].map((id) => baseline.byReward.get(`10:${id}`)),
            [200, 400, 200],
        )

        const ten = claimMaterialChest(true, 10)
        assert.equal(activeDungeonChestRewardMultiplier(), 10)
        assert.equal(ten.byType[10], baseline.byType[10] * 10)
        assert.equal(ten.byType[15], baseline.byType[15] * 10)
        assert.equal(ten.experienceGain, baseline.experienceGain * 10)
        assert.equal(ten.staminaSpent, baseline.staminaSpent)
        assert.deepEqual(
            ['4', '10', '11'].map((id) => ten.byReward.get(`10:${id}`)),
            [2000, 4000, 2000],
        )

        const twenty = claimMaterialChest(true, 20)
        assert.equal(activeDungeonChestRewardMultiplier(), 20)
        assert.equal(twenty.byType[10], baseline.byType[10] * 20)
        assert.equal(twenty.byType[15], baseline.byType[15] * 20)
        assert.equal(twenty.experienceGain, baseline.experienceGain * 20)
        assert.equal(twenty.staminaSpent, baseline.staminaSpent)
        assert.deepEqual(
            ['4', '10', '11'].map((id) => twenty.byReward.get(`10:${id}`)),
            [4000, 8000, 4000],
        )
    } finally {
        setDungeonChest(false, 10)
        setMultiplier(false, 10)
    }
})
