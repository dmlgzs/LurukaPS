import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode, nodeConditions, conditionValue } from '../src/tasks.js'
import { guidedConditionValue } from '../src/guided-conditions.js'

test('guided shop counts read just the configured single and bundle slots after inventory is consumed', () => {
    const history = {
        '200001:2010101': { count: 3 },
        '200001:2010102': { count: 1 },
        '200023:2050101': { count: 1 },
        '200023:2050102': { count: 2 },
    }
    const reads = []
    const state = {
        shopPurchases: new Proxy(history, {
            ownKeys() {
                assert.fail('must not scan all purchases')
            },
            get(target, key) {
                reads.push(key)
                return target[key]
            },
        }),
    }
    assert.equal(guidedConditionValue(1060111, state), 13)
    assert.deepEqual(reads.sort(), ['200001:2010101', '200001:2010102'])
    assert.equal(guidedConditionValue(4020011, state), 3)
    history['200001:2010102'].count = 2
    assert.equal(guidedConditionValue(1060111, state), 23)
    assert.equal(guidedConditionValue(1060111, {}), 0)
})

test('current main seed-shop node advances only after actual purchases and preserves purchase progress on reply rollback', () => {
    const f = petModelFixture('task-seed-shop-current'),
        graph = new TaskGraphs(f.tables).get(106010),
        node = graph.nodes.get(190),
        condition = nodeConditions(node)[0],
        context = { taskId: 106010, nodeId: 190, index: 0 },
        request = { task_id: 106010, node_id: 190 },
        basket = (times) => ({ shop_id: 200001, items: [{ slot_id: 2010101, goods_id: 2010101, times }] }),
        stock = () => f.state().player.sbag_infos.items.reduce((n, x) => n + (x.itemid === 310001 ? x.itemnum : 0), 0),
        value = () => conditionValue(condition, f.state(), context),
        packet = f.game.packet,
        buyEntry = f.protocol.byName.get('CSProtoShopBuyItems'),
        decode = (frame) => f.protocol.decode(f.protocol.byId.get(frame.id).rsp, frame.payload)
    try {
        assert.equal(f.tables.find('task_condition', 1060111).condition, '12033|200001|3|310|310001|4')
        assert.equal(f.tables.get('goods').find((row) => row.goodsId === 2010101).costId, '10#103#0')
        // Trusted mid-story checkpoint, not a replay of earlier chapters. Keep
        // the normal new-account assets; no purchase or condition is prefilled.
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 100
            s.taskRecords = [106001, 106002, 106009].map((task_id, i) => ({ task_id, count: 1, time: i + 1 }))
            s.taskEpochs[106010] = 1
            s.tasks = [
                {
                    task_id: 106010,
                    nodes: [makeNode(graph, 190, s)],
                    finish_nodes: [189],
                    reward_nodes: [],
                    client_trace: true,
                },
            ]
        })
        const initialStock = stock(),
            initialAttrs = f.state().player.attr_infos.attrs
        assert.equal(value(), 0)
        f.call('TaskClientBefore', request)
        assert.equal(f.state().tasks.find((t) => t.task_id === 106010).nodes[0].client_before, true)
        f.call('ShopBuyItems', basket(3))
        assert.equal(stock(), initialStock + 3)
        assert.equal(value(), 3)
        const partial = f.state()
        assert.throws(() => f.call('TaskClientCondAfter', { ...request, indexes: [0] }), /not complete/)
        assert.deepEqual(f.state(), partial)
        let intercepted = false
        f.game.packet = function (id, payload, ...rest) {
            if (id === buyEntry.id) {
                intercepted = true
                throw new Error('seed purchase reply encoding failed')
            }
            return packet.call(this, id, payload, ...rest)
        }
        assert.throws(() => f.call('ShopBuyItems', basket(1)), /seed purchase reply encoding failed/)
        assert(intercepted)
        assert.deepEqual(f.state(), partial, 'the last seed and purchase counter must roll back together')
        f.game.packet = packet
        const bought = f.call('ShopBuyItems', basket(1))
        const playerSync = f.protocol.byName.get('CSProtoSyncPlayerData').id
        const updates = bought.filter((p) => p.id === playerSync)
        assert.equal(updates.length, 1)
        assert(bought.indexOf(updates[0]) < bought.findIndex((p) => p.id === buyEntry.id))
        const delta = decode(updates[0])
        assert.equal(delta.sbag_infos.items.find((item) => item.itemid === 310001).itemnum, initialStock + 4)
        assert(!delta.heros_info && !delta.group_mgrs?.length)
        assert.equal(
            decode(bought.find((p) => p.id === 6072)).shop_info.shop_items.find((item) => item.slot_id === 2010101)
                .buy_times,
            4,
        )
        assert.equal(decode(bought.find((p) => p.id === buyEntry.id)).rewards[0].rewards[0].itemid, 310001)
        assert.equal(stock(), initialStock + 4)
        assert.equal(value(), 4)
        assert.deepEqual(f.state().player.attr_infos.attrs, initialAttrs, 'a table-defined free seed costs no currency')
        f.call('TaskClientCondAfter', { ...request, indexes: [0] })
        const expBefore = BigInt(f.state().home.experienceTotal ?? 0)
        const settled = f.call('TaskClientAfter', request)
        const ack = settled.find((p) => p.id === f.protocol.byName.get('CSProtoTaskClientAfter').id)
        const playerFrames = settled.filter((p) => p.id === playerSync)
        assert.equal(playerFrames.length, 1)
        assert(settled.indexOf(playerFrames[0]) < settled.indexOf(ack))
        assert.equal(
            decode(playerFrames[0]).attr_infos.attrs.find((row) => row.attr_id === 1003).attr_val,
            String(expBefore + 200n),
        )
        assert(decode(ack).rewards.some((row) => row.itemtype === 10 && row.itemid === 1003 && row.itemnum === 200))
        assert(settled.some((p) => p.id === f.protocol.byName.get('CSProtoHomeSync').id))
        const task = f.state().tasks.find((t) => t.task_id === 106010)
        assert(task.finish_nodes.includes(190))
        assert.deepEqual(
            task.nodes.map((n) => n.node_id),
            node.nextNodeIdList,
        )
        const completed = f.state()
        f.call('TaskClientAfter', request)
        assert.equal(f.state().home.experienceTotal, completed.home.experienceTotal)
        assert.equal(stock(), initialStock + 4)
        assert.deepEqual(f.state().shopPurchases, completed.shopPurchases)
        assert.deepEqual(
            f.state().tasks.find((t) => t.task_id === 106010),
            task,
        )
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
