import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { configuration } from '../src/config.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { currentTeachingRoute } from '../src/current-teaching-route.js'
import { getEntrustCatalog } from '../src/entrust.js'
import { ErrorCode } from '../src/error-codes.js'
import { itemGiftRewards } from '../src/item-gifts.js'
import { Tables, seedPlayer } from '../src/player.js'
import { grantRewards } from '../src/rewards.js'

// Shapes first seen in the 1.1 export, reproduced on the configured tables.
const fresh = () => new Tables(configuration().tables)
const text = (value) => Buffer.from(String(value)).toString('base64')

test('a promised gift drop is certain by its sixth opening and the misses are saved', (t) => {
    const GIFT = 1999998,
        DROP = 999998
    const f = achievementFixture('gift-promise', ':memory:', {
        prepareTables(tables) {
            const gift = tables.get('common_item').find((row) => row.useType === 2)
            tables.cache.set('common_item', [
                ...tables.get('common_item'),
                { ...gift, id: GIFT, useFunction: String(DROP), giftBagReward: '' },
            ])
            const base = { ...tables.get('drop')[0], dropId: DROP, dropGroupId: 1, type: 3, minValue: 1, maxValue: 1 }
            tables.cache.set('drop', [
                ...tables.get('drop'),
                { ...base, id: 9999981, weight: 16, itemId: 1000001, allowanceValue: 6 },
                { ...base, id: 9999982, weight: 84, itemId: 1000002, allowanceValue: 0 },
            ])
        },
    })
    t.after(() => f.store.close())
    let roll = 50
    f.game.rng = (max) => (max === 100 ? roll : 0)
    f.store.transact(f.session.id, 0, (s) => {
        grantRewards(f.tables, s, [{ itemtype: 3, itemid: GIFT, itemnum: 20 }])
    })
    const open = (num) => {
        const packets = f.call('UseItem', { itemid: GIFT, num })
        return f.reply(packets, f.protocol.byName.get('CSProtoUseItem').id).rewards.map((r) => [r.itemid, r.itemnum])
    }
    const hits = (rows) => rows.filter(([id]) => id === 1000001).reduce((n, [, count]) => n + count, 0)
    assert.equal(hits(open(5)), 0)
    assert.deepEqual(f.state().dropAllowances, { [`${DROP}:1`]: 5 })
    assert.equal(hits(open(1)), 1, 'the sixth is certain')
    open(3)
    roll = 0
    assert.equal(hits(open(1)), 1)
    roll = 50
    assert.equal(hits(open(5)), 0, 'an early hit starts the count again')
    assert.equal(hits(open(1)), 1)
    const gift = f.tables.find('common_item', GIFT)
    assert.throws(() => itemGiftRewards(f.tables, gift, { num: 1 }, () => 0), { code: ErrorCode.FunctionClosed })
})

test('usable story actors without a talent progression stay out of the permanent roster', (t) => {
    const ACTOR = 199998
    const actor = (tables) =>
        tables.cache.set('hero', [...tables.get('hero'), { ...tables.find('hero', 199001), id: ACTOR }])
    const f = achievementFixture('story-actor', ':memory:', { prepareTables: actor })
    t.after(() => f.store.close())
    const gm = (command, ...args) => f.call('GMCommand', { command: text(command), args: args.map(text) })
    gm('giveallheroes')
    const owned = () => f.state().player.heros_info.heros.map((hero) => hero.conf_id)
    assert(owned().length > 10)
    assert(!owned().includes(ACTOR))
    assert.throws(() => gm('give', 1, ACTOR, 1), { code: ErrorCode.GameConfig })
    const tables = fresh()
    actor(tables)
    const seeded = seedPlayer(tables, 9, 'seed', { mode: 'sandbox' }).player.heros_info.heros
    assert(seeded.length > 10 && !seeded.some((hero) => hero.conf_id === ACTOR))
})

test('rows of another map do not block a crisis scene', () => {
    const plain = fresh(),
        mixed = fresh(),
        { scene, crisis } = getEntrustCatalog(plain).get(10101, 'crisis'),
        name = 'worldmap_' + scene.id,
        rows = mixed.get(name),
        tagged = rows.find((row) => row.commonTag)
    mixed.cache.set(name, [...rows, { ...tagged, id: 1999998, cityId: scene.id + 1 }])
    assert.deepEqual(crisisBlueprintPlan(mixed, scene, crisis), crisisBlueprintPlan(plain, scene, crisis))
    const duplicate = fresh()
    duplicate.cache.set(name, [...rows, { ...rows[0] }])
    assert.throws(() => crisisBlueprintPlan(duplicate, scene, crisis), { code: ErrorCode.GameConfig })
})

test('a character lesson with a copied enemy preview uses its only solo and team rooms', () => {
    const tables = fresh(),
        lesson = (train, dungeon) => currentTeachingRoute(tables, dungeon, train)
    const found = tables
        .get('train_task')
        .filter((row) => row.groupType === 2)
        .map((train) => {
            const dungeon = tables.find('dungeon', train.dungeonId)
            try {
                return { train, dungeon, scenes: lesson(train, dungeon).scenes.map((row) => row.scene.id) }
            } catch {
                return null
            }
        })
        .filter((row) => row?.scenes.length === 2)
    const other = { enemy: '310001#1|310436#2|310089#7' }
    let recovered = 0
    for (const { train, dungeon, scenes } of found) {
        let route
        try {
            route = lesson(train, { ...dungeon, ...other })
        } catch (error) {
            assert.equal(error.code, ErrorCode.InstanceSceneConfNotExist, 'several rooms remain ambiguous')
            continue
        }
        assert.deepEqual(
            route.scenes.map((row) => row.scene.id),
            scenes,
        )
        recovered++
    }
    assert(recovered > 0)
})
