import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { conditionValue, makeNode, nodeConditions } from '../src/tasks.js'
import { deliveryRequirements, submitTaskItems } from '../src/task-delivery.js'
import { subItemRequirements, subItemRows, validateSubItemTarget } from '../src/task-sub-item.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    graphDir = path.resolve(tables.dir, '../Config/Task')
const rawGraph = (id) => JSON.parse(fs.readFileSync(path.join(graphDir, `ast_task_client_${id}.json`), 'utf8'))
const rawNodes = (id) =>
    new Map(
        [...(rawGraph(id).nodes ?? []), ...(rawGraph(id).nextNodes ?? []), ...(rawGraph(id).remainNodes ?? [])].map(
            (entry) => [entry.__type_TaskBaseNodeData.id, entry.__type_TaskBaseNodeData],
        ),
    )
const state = () => ({
    taskEpochs: {},
    taskDeliveries: {},
    taskItems: [],
    shopPurchases: {},
    tasks: [],
    world: { map_id: 100 },
    player: { basic_info: { diamond: 0, gold: 0 }, attr_infos: { attrs: [] } },
})
const cond = (id, type, data, base = {}) => ({
    conditionId: id,
    contentType: 0,
    index: 0,
    __type_TaskConditionBaseData: { [type]: data, mapData: { sceneId: 100 }, ...base },
})

test('2515 submitTaskItem reads the shipped task-item pair and completes only from a validated delivery', () => {
    const node = rawNodes(816012).get(10),
        condition = nodeConditions(node)[0]
    assert.equal(condition.conditionId, 2515)
    const data = condition.__type_TaskConditionBaseData.__type_TaskCondSubItemData
    assert.deepEqual(subItemRows(data), [{ itemId: 450055, count: 1 }])
    assert.deepEqual([...subItemRequirements(condition).requirements], [['20:450055', 1]])
    const s = state(),
        context = { taskId: 816012, nodeId: 10, index: 0 }
    s.taskEpochs[816012] = 3
    assert.equal(conditionValue(condition, s, context), 0)
    s.taskDeliveries['816012:3:10:0'] = { '20:450055': 1 }
    assert.equal(conditionValue(condition, s, context), 1)
    // A new task epoch must not inherit the previous attempt's receipt.
    s.taskEpochs[816012] = 4
    assert.equal(conditionValue(condition, s, context), 0)
    // Boundary: a two-item requirement is not met by one delivered item.
    const twice = structuredClone(condition)
    twice.__type_TaskConditionBaseData.__type_TaskCondSubItemData.__field_15403 = 2
    s.taskEpochs[816012] = 3
    assert.equal(conditionValue(twice, s, context), 0)
    s.taskDeliveries['816012:3:10:0'] = { '20:450055': 2 }
    assert.equal(conditionValue(twice, s, context), 1)
    // Reverse: an unnamed item pair without either half is not guessed.
    const bad = structuredClone(condition)
    delete bad.__type_TaskConditionBaseData.__type_TaskCondSubItemData.__field_15402
    assert.throws(
        () => subItemRequirements(bad),
        (e) => e.code === ErrorCode.GameConfig,
    )
})

test('2515 target NPC and scene are validated before a submission is consumed', () => {
    const condition = nodeConditions(rawNodes(816012).get(10))[0]
    validateSubItemTarget(tables, { world: { map_id: 100 } }, condition)
    assert.throws(() => validateSubItemTarget(tables, { world: { map_id: 200 } }, condition), /different map/)
    const staticCondition = nodeConditions(rawNodes(818001).get(9))[0]
    validateSubItemTarget(tables, { world: { map_id: 200 } }, staticCondition)
    const fake = structuredClone(staticCondition)
    fake.__type_TaskConditionBaseData.__type_TaskCondSubItemData.npcId = 1
    assert.throws(() => validateSubItemTarget(tables, { world: { map_id: 200 } }, fake), /not in the scene/)
})

test('2515 9854 submission consumes task items and records the exact delivery', () => {
    const condition = nodeConditions(rawNodes(816012).get(10))[0],
        s = state()
    s.taskItems = [{ item_id: 450055, item_num: 1 }]
    const spec = deliveryRequirements(condition)
    assert.deepEqual([...spec.requirements], [['20:450055', 1]])
    const c = { tables, state: s, now: 1, push: () => {}, randomInt: () => 0 }
    const context = { taskId: 816012, nodeId: 10, index: 0 }
    assert.throws(() => submitTaskItems(c, condition, context, [{ item_type: 20, item_id: 450021, item_count: 1 }]))
    assert.equal(s.taskItems[0].item_num, 1)
    submitTaskItems(c, condition, context, [{ item_type: 20, item_id: 450055, item_count: 1 }])
    assert.equal(s.taskItems[0].item_num, 0)
    assert.deepEqual(s.taskDeliveries['816012:0:10:0'], { '20:450055': 1 })
    assert.equal(conditionValue(condition, s, context), 1)
    // Reverse: the same request in another scene is rejected before spending.
    s.taskItems = [{ item_id: 450055, item_num: 1 }]
    s.world.map_id = 200
    assert.throws(() => submitTaskItems(c, condition, context, [{ item_type: 20, item_id: 450055, item_count: 1 }]))
    assert.equal(s.taskItems[0].item_num, 1)
})

test('2509 dungeon entry and 2524 leave dungeon use the campaign run and clear receipts', () => {
    const enter = cond(2509, '__type_TaskCondDungeonData', {
        dungeonId: 3120,
        dungeonGroupId: 0,
        isOver: false,
        count: 1,
        gotoDungeon: false,
    })
    const s = state()
    assert.equal(conditionValue(enter, s), 0)
    s.storyCampaign = { dungeon_id: 3120, status: 2 }
    assert.equal(conditionValue(enter, s), 1)
    s.storyCampaign = { dungeon_id: 999, status: 2 }
    assert.equal(conditionValue(enter, s), 0)
    s.storyCampaignClears = { 3120: { count: 1 } }
    assert.equal(conditionValue(enter, s), 1)
    // Boundary: a two-entry requirement needs two recorded runs/clears.
    const twice = structuredClone(enter)
    twice.__type_TaskConditionBaseData.__type_TaskCondDungeonData.count = 2
    assert.equal(conditionValue(twice, s), 0)
    s.storyCampaignClears[3120].count = 2
    assert.equal(conditionValue(twice, s), 1)
    // Reverse: malformed dungeon identity is rejected, not treated as complete.
    const bad = structuredClone(enter)
    bad.__type_TaskConditionBaseData.__type_TaskCondDungeonData.dungeonId = 0
    assert.throws(
        () => conditionValue(bad, s),
        (e) => e.code === ErrorCode.GameConfig,
    )

    const leave = cond(2524, '__type_TaskCondLeaveDungeonData', {
        dungeonId: 318,
        dungeonGroupId: 60,
        isOver: false,
        count: 1,
    })
    const l = state()
    assert.equal(conditionValue(leave, l, { tables }), 0)
    l.storyCampaignClears = { 318: { count: 1 } }
    assert.equal(conditionValue(leave, l, { tables }), 1)
    // Boundary: re-entering the same dungeon hides the older clear again.
    l.storyCampaign = { dungeon_id: 318, status: 2 }
    assert.equal(conditionValue(leave, l, { tables }), 0)
    l.storyCampaign.status = 3
    assert.equal(conditionValue(leave, l, { tables }), 1)
    // Reverse: a condition group that disagrees with the dungeon table is rejected.
    const wrong = structuredClone(leave)
    wrong.__type_TaskConditionBaseData.__type_TaskCondLeaveDungeonData.dungeonGroupId = 61
    assert.throws(
        () => conditionValue(wrong, l, { tables }),
        (e) => e.code === ErrorCode.GameConfig,
    )
})

test('2789 scan count verifies the scene and spatial scope instead of accepting a bare report', () => {
    const plain = cond(2789, '__type_TaskCondScanCountData', { delayTime: 2 })
    const s = state()
    assert.equal(conditionValue(plain, s), 1)
    s.world.map_id = 101
    assert.equal(conditionValue(plain, s), 0)
    const scoped = cond(2789, '__type_TaskCondScanCountData', {
        delayTime: 2,
        spatialScope: {
            enabled: true,
            sceneId: 100,
            shapeType: 1,
            position: { x: 0, y: 0, z: 0 },
            scale: { x: 5, y: 5, z: 5 },
        },
    })
    s.world = { map_id: 100, pos: { x: 0, y: 0, z: 0 } }
    assert.equal(conditionValue(scoped, s), 1)
    s.world.pos = { x: 600, y: 0, z: 0 }
    assert.equal(conditionValue(scoped, s), 0)
    s.world.pos = { x: 499, y: 0, z: 0 }
    assert.equal(conditionValue(scoped, s), 1)
    s.world.map_id = 101
    assert.equal(conditionValue(scoped, s), 0)
    delete s.world.pos
    s.world.map_id = 100
    assert.equal(conditionValue(scoped, s), 0)
    // Reverse: a negative client delay is not silently clamped.
    const bad = cond(2789, '__type_TaskCondScanCountData', { delayTime: -1 })
    assert.throws(
        () => conditionValue(bad, s),
        (e) => e.code === ErrorCode.GameConfig,
    )
})

test('7001 shopping counts real purchases of the configured goods only', () => {
    const shopping = cond(7001, '__type_TaskCondShoppingData', {
        npcId: 400001,
        goodsId: 2010101,
        shopId: 200001,
        buyCount: 2,
    })
    const s = state()
    assert.equal(conditionValue(shopping, s, { tables }), 0)
    s.shopPurchases = { '200001:2010101': { period: 0, count: 1, goodsId: 2010101 } }
    assert.equal(conditionValue(shopping, s, { tables }), 0)
    s.shopPurchases['200001:2010101'].count = 2
    assert.equal(conditionValue(shopping, s, { tables }), 1)
    // Legacy receipt without goodsId resolves its slot through the tables.
    s.shopPurchases = { '200001:2010101': { period: 0, count: 2 } }
    assert.equal(conditionValue(shopping, s, { tables }), 1)
    // Another shop's purchase never counts, even with a forged goodsId.
    s.shopPurchases = { '200002:2200002': { period: 0, count: 9, goodsId: 2010101 } }
    assert.equal(conditionValue(shopping, s, { tables }), 0)
    // The shipped orphan 100037 target shop does not sell its goods: honest 0.
    const shipped = cond(7001, '__type_TaskCondShoppingData', {
        npcId: 400001,
        goodsId: 2200002,
        shopId: 200002,
        buyCount: 1,
    })
    s.shopPurchases = { '200002:2200002': { period: 0, count: 1, goodsId: 2200002 } }
    assert.equal(conditionValue(shipped, s, { tables }), 0)
    // Reverse: malformed quantities are rejected.
    const bad = structuredClone(shopping)
    bad.__type_TaskConditionBaseData.__type_TaskCondShoppingData.buyCount = 0
    assert.throws(
        () => conditionValue(bad, s, { tables }),
        (e) => e.code === ErrorCode.GameConfig,
    )
})

test('an unknown condition id is still unsupported and makeNode keeps the shipped graph shape', () => {
    const s = state()
    assert.equal(conditionValue(cond(9999, '__type_TaskCondUnknownData', {}), s), 0)
    const node = rawNodes(816012).get(10)
    s.taskEpochs[816012] = 0
    const made = makeNode({ config: { id: 816012 }, nodes: new Map([[10, node]]) }, 10, s)
    assert.deepEqual(made.node_values, [0])
})
