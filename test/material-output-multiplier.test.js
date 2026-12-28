import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-material-output-'))
const settingsFile = path.join(artifacts, 'world-collection-multiplier.json')
fs.writeFileSync(
    settingsFile,
    JSON.stringify(
        {
            revision: 1,
            enabled: false,
            multiplier: 10,
            dungeonChestEnabled: false,
            dungeonChestMultiplier: 10,
            hatchSpeedEnabled: false,
            hatchSpeedMultiplier: 10,
        },
        null,
        4,
    ) + '\n',
)
process.env.LURUKAPS_WORLD_COLLECTION_MULTIPLIER_FILE = settingsFile
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'reward-source.jsonl')

const [
    { worldCollectionMultiplier },
    { fixture: homeFixture, tables: homeTables },
    { ranchFixture },
    { farmHarvestFixture },
    { storeFarmHarvest },
] = await Promise.all([
    import('../src/world-collection-multiplier-settings.js'),
    import('./home-collection-fixture.js'),
    import('./ranch-fixture.js'),
    import('./farm-harvest-fixture.js'),
    import('../src/farm-storage.js'),
])

function setMaterialMultiplier(enabled, multiplier) {
    return worldCollectionMultiplier.save({ ...worldCollectionMultiplier.get(), enabled, multiplier })
}

const stock = (state, id) =>
    state.player.sbag_infos.items.filter((item) => item.itemid === id).reduce((sum, item) => sum + item.itemnum, 0)
const currency = (state, id) => Number(state.player.attr_infos.attrs.find((item) => item.attr_id === id)?.attr_val ?? 0)

function seedHome(f, entries, guid = 100) {
    f.edit((state) => {
        const build = state.home.builds.find((row) => row.guid === guid)
        build.collect_build_data = {
            guid,
            build_id: build.build_id,
            pet_guid: '0',
            start_time: 0,
            product_infos: [],
            items: entries.map(([id, count]) => {
                const product = homeTables.find('products_collection', id)
                const drop = homeTables.find('home_drop', product.homeDropId)
                return {
                    item_type: drop.itemType,
                    item_id: Number(drop.itemId),
                    item_num: count,
                    source_product_id: id,
                }
            }),
        }
    })
}

test('real home collection claims multiply materials and currencies but leave home experience and eggs unchanged', () => {
    const f = homeFixture()
    try {
        setMaterialMultiplier(true, 10)
        seedHome(
            f,
            [
                [131000101, 2],
                [1300511450, 1],
            ],
            100,
        )
        seedHome(f, [[135000101, 3]], 103)
        seedHome(f, [[138000401, 1]], 104)
        const before = f.state()
        const out = f.call('CollectGetReward', { guid: [100, 103, 104] })
        const response = out.find((packet) => packet.id === 6529).data,
            after = f.state()
        assert.equal(response.rewards.find((row) => row.itemtype === 3 && row.itemid === 300000)?.itemnum, 20)
        assert.equal(response.rewards.find((row) => row.itemtype === 10 && row.itemid === 700)?.itemnum, 30)
        assert.equal(response.rewards.find((row) => row.itemtype === 10 && row.itemid === 1003)?.itemnum, 1)
        assert.equal(response.rewards.filter((row) => row.itemtype === 14).length, 1)
        assert.equal(stock(after, 300000), stock(before, 300000) + 20)
        assert.equal(currency(after, 700), currency(before, 700) + 30)
        assert.equal(BigInt(after.home.experienceTotal), BigInt(before.home.experienceTotal) + 1n)
        assert.equal(after.petEggs?.length ?? 0, (before.petEggs?.length ?? 0) + 1)
    } finally {
        setMaterialMultiplier(false, 10)
        f.close()
    }
})

test('real world collection building claims share material scaling and keep home experience unchanged', () => {
    const f = homeFixture()
    try {
        setMaterialMultiplier(true, 10)
        const world = homeTables.get('home_collection_world')[0]
        const product = homeTables.find('products_collection', 131000101)
        const drop = homeTables.find('home_drop', product.homeDropId)
        const xpProduct = homeTables.find('products_collection', 1300511450)
        const xpDrop = homeTables.find('home_drop', xpProduct.homeDropId)
        const building = homeTables
            .get('home_building_collection')
            .find((row) => row.groupId === world.groupId && row.level === 1)
        f.edit((state) => {
            state.home.worldCollections = {
                [world.id]: {
                    collect_id: world.id,
                    build_id: building.id,
                    guid: 1000 + world.id,
                    items: [
                        {
                            item_type: drop.itemType,
                            item_id: Number(drop.itemId),
                            item_num: 2,
                            source_product_id: product.id,
                        },
                        {
                            item_type: xpDrop.itemType,
                            item_id: Number(xpDrop.itemId),
                            item_num: 1,
                            source_product_id: xpProduct.id,
                        },
                    ],
                },
            }
        })
        const before = f.state()
        const out = f.call('CollectGetReward', { guid: [1000 + world.id] })
        const response = out.find((packet) => packet.id === 6529).data,
            after = f.state()
        assert.equal(
            response.rewards.find((row) => row.itemtype === 3 && row.itemid === Number(drop.itemId))?.itemnum,
            20,
        )
        assert.equal(response.rewards.find((row) => row.itemtype === 10 && row.itemid === 1003)?.itemnum, 1)
        assert.equal(stock(after, Number(drop.itemId)), stock(before, Number(drop.itemId)) + 20)
        assert.equal(BigInt(after.home.experienceTotal), BigInt(before.home.experienceTotal) + 1n)
    } finally {
        setMaterialMultiplier(false, 10)
        f.close()
    }
})

test('real ranch floor pickup multiplies material drops', () => {
    const f = ranchFixture('material-multiplier-ranch-pickup')
    try {
        setMaterialMultiplier(true, 10)
        f.assign()
        f.elapse(f.productionPeriod())
        f.tick()
        const drops = f.state().home.ranches[201].drops
        assert(drops.length > 0)
        for (const drop of drops) {
            const config = f.tables.find('home_drop', drop.drop_id)
            assert(drop.item.itemnum >= config.minValue && drop.item.itemnum <= config.maxValue)
        }
        const selected = drops[0],
            before = stock(f.state(), selected.item.itemid)
        f.call('RanchPlayerGetReward', { block_id: 201, reward_guids: [selected.guid] })
        assert.equal(stock(f.state(), selected.item.itemid), before + selected.item.itemnum * 10)
        assert(!f.state().home.ranches[201].drops.some((drop) => drop.guid === selected.guid))
    } finally {
        setMaterialMultiplier(false, 10)
        f.close()
    }
})

test('ranch warehouse claims multiply materials and coins but leave home experience unchanged', () => {
    const f = ranchFixture('material-multiplier-ranch-store')
    try {
        setMaterialMultiplier(true, 10)
        f.store.transact(f.session.id, 0, (state) => {
            state.home.ranches[201].stores = [
                { itemtype: 3, itemid: 302011, itemnum: 2 },
                { itemtype: 10, itemid: 103, itemnum: 3 },
                { itemtype: 10, itemid: 1003, itemnum: 5 },
            ]
        })
        const before = f.state()
        const out = f.call('RanchGetStoreReward', { u32: 201 })
        const reply = f.protocol.decode('Rewards', out.find((packet) => packet.id === 6163).payload),
            after = f.state()
        assert.equal(reply.rewards.find((row) => row.itemtype === 3 && row.itemid === 302011)?.itemnum, 20)
        assert.equal(reply.rewards.find((row) => row.itemtype === 10 && row.itemid === 103)?.itemnum, 30)
        assert.equal(reply.rewards.find((row) => row.itemtype === 10 && row.itemid === 1003)?.itemnum, 5)
        assert.equal(stock(after, 302011), stock(before, 302011) + 20)
        assert.equal(currency(after, 103), currency(before, 103) + 30)
        assert.equal(BigInt(after.home.experienceTotal), BigInt(before.home.experienceTotal) + 5n)
        assert.deepEqual(after.home.ranches[201].stores, [])
    } finally {
        setMaterialMultiplier(false, 10)
        f.close()
    }
})

test('manual farm harvest multiplies crops and returned seeds but not home experience', () => {
    const f = farmHarvestFixture('material-multiplier-farm-manual')
    try {
        setMaterialMultiplier(true, 10)
        const plan = f.grow(31, 100, { seedReturn: true })
        const seedRow = plan.rewards.find((row) => row.itemtype === 3 && row.itemid === 310901)
        assert(seedRow)
        const before = f.state()
        f.harvest()
        const after = f.state()
        for (const row of plan.rewards.filter((entry) => entry.itemtype === 3))
            assert.equal(
                stock(after, row.itemid) - stock(before, row.itemid),
                row.itemnum * 10,
                `scaled farm item ${row.itemid}`,
            )
        const xpPlan = f.grow(1)
        const xpRow = xpPlan.rewards.find((row) => row.itemtype === 10 && row.itemid === 1003)
        assert(xpRow)
        const beforeXp = f.state()
        f.harvest()
        const afterXp = f.state()
        assert.equal(
            BigInt(afterXp.home.experienceTotal) - BigInt(beforeXp.home.experienceTotal),
            BigInt(xpRow.itemnum),
        )
    } finally {
        setMaterialMultiplier(false, 10)
        f.close()
    }
})

test('pet-assigned farm harvest keeps base storage then multiplies crops and seeds on warehouse claim', () => {
    const f = farmHarvestFixture('material-multiplier-farm-store')
    try {
        setMaterialMultiplier(true, 10)
        const plan = f.grow(31, 100, { seedReturn: true })
        const before = f.state()
        f.edit((state) => {
            const farmHouse = state.home.builds.find((row) => row.guid === 20)
            storeFarmHarvest(f.tables, state, farmHouse, structuredClone(plan.rewards))
        })
        const house = f.state().home.builds.find((row) => row.guid === 20)
        const stored = structuredClone(house.auto_info.crops)
        assert(stored.some((row) => row.itemtype === 3 && row.itemid === 310901))
        assert(stored.some((row) => row.itemtype === 10 && row.itemid === 1003))
        f.call('GetAutoWorkCropReward', { u32: 20 })
        const after = f.state()
        for (const row of stored.filter((entry) => entry.itemtype === 3))
            assert.equal(
                stock(after, row.itemid) - stock(before, row.itemid),
                row.itemnum * 10,
                `scaled stored farm item ${row.itemid}`,
            )
        for (const row of stored.filter((entry) => entry.itemtype === 10 && entry.itemid === 1003))
            assert.equal(BigInt(after.home.experienceTotal) - BigInt(before.home.experienceTotal), BigInt(row.itemnum))
    } finally {
        setMaterialMultiplier(false, 10)
        f.close()
    }
})

test('auto-received farm seeds multiply when they enter the seed box and are not scaled again on claim', () => {
    const f = farmHarvestFixture('material-multiplier-farm-seeds')
    try {
        setMaterialMultiplier(true, 10)
        f.edit((state) => {
            state.home.cropOptions = 2
        })
        const plan = f.grow(31, 100, { seedReturn: true })
        const seedRow = plan.rewards.find((row) => row.itemtype === 3 && row.itemid === 310901)
        assert(seedRow)
        const beforeSeed = f
            .state()
            .home.builds.find((row) => row.guid === 20)
            .auto_info.seeds.filter((row) => row.itemid === 310901)
            .reduce((sum, row) => sum + row.itemnum, 0)
        f.edit((state) => {
            const farmHouse = state.home.builds.find((row) => row.guid === 20)
            storeFarmHarvest(f.tables, state, farmHouse, structuredClone(plan.rewards))
        })
        const harvested = f.state()
        const house = harvested.home.builds.find((row) => row.guid === 20)
        const seedCount = house.auto_info.seeds
            .filter((row) => row.itemid === 310901)
            .reduce((sum, row) => sum + row.itemnum, 0)
        assert.equal(seedCount - beforeSeed, seedRow.itemnum * 10)
        assert(!house.auto_info.crops.some((row) => row.itemtype === 3 && row.itemid === 310901))
        const stored = structuredClone(house.auto_info.crops)
        f.call('GetAutoWorkCropReward', { u32: 20 })
        const after = f.state()
        for (const row of stored.filter((entry) => entry.itemtype === 3))
            assert.equal(
                stock(after, row.itemid) - stock(harvested, row.itemid),
                row.itemnum * 10,
                `scaled warehouse item ${row.itemid}`,
            )
        const afterSeed = after.home.builds
            .find((row) => row.guid === 20)
            .auto_info.seeds.filter((row) => row.itemid === 310901)
            .reduce((sum, row) => sum + row.itemnum, 0)
        assert.equal(afterSeed, seedCount)
        const beforeWithdraw = stock(after, 310901)
        f.call('OperateSeedStorehouse', {
            build_guid: 20,
            operate_type: 2,
            seed: { itemtype: 3, itemid: 310901, itemnum: 1 },
        })
        assert.equal(stock(f.state(), 310901), beforeWithdraw + 1)
    } finally {
        setMaterialMultiplier(false, 10)
        f.close()
    }
})

test('GM page exposes the shared collection and production multiplier wording', () => {
    const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'),
        app = fs.readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
    for (const token of [
        '<h2>采集与产出倍数</h2>',
        '家园/世界采集建筑',
        '牧场和农田',
        '家园经验',
        '材料、种子与货币产出倍率',
    ])
        assert(html.includes(token), `index.html includes ${token}`)
    for (const token of [
        "'world-collection': '采集与产出倍数'",
        '采集与产出倍率必须为 1 至 20 的整数。',
        '已保存：采集与产出',
    ])
        assert(app.includes(token), `app.js includes ${token}`)
})
