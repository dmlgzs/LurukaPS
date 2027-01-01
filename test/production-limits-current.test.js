import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import { bagItems } from './helpers/valid-player-data.js'
import productionWorkPolicy from '../configs/production-work-policy.json' with { type: 'json' }

function fixture(name) {
    const f = productionWorkGameFixture(name, { productionWorkPolicy, layoutVersion: 5 })
    f.call('PetStationInHomeHub', { type: 1, pet_guid: f.workerGuid })
    f.edit((s) => {
        s.player.sbag_infos.items.push(
            ...bagItems([3100012, 317001, 3100013, 3100016].map((itemid) => ({ itemid, itemnum: 20 }))),
        )
        s.home.technology.levels[33010] = { level: 1, lastTime: 0 }
    })
    const formula = (packets, id) =>
        packets
            .filter((p) => p.id === 6102)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).formula ?? [])
            .filter((r) => r.product_id === id)
            .at(-1)?.craft_count
    return { ...f, formula }
}
const limit = { code: ErrorCode.ProductNumOverLimit }

test('6111 protects paid building slots and unique saddles when the workshop rolls extra output', () => {
    const f = productionWorkGameFixture('workshop-bonus-cap', { productionWorkPolicy, layoutVersion: 5, satiety: 100 })
    try {
        f.game.rng = () => 0
        f.edit((s) => {
            s.home.level = 15
            s.player.basic_info.lv = 40
            s.home.technology.levels[10107] = { level: 1, lastTime: 0 }
            s.home.technology.levels[33010] = { level: 1, lastTime: 0 }
            s.player.sbag_infos.items.push(...bagItems([{ itemid: 317001, itemnum: 80 }]))
        })
        const quantity = (id) => f.state().home.inventory.find((r) => r.build_id === id)?.total_num ?? 0
        const produce = (product_id, count = 1) => {
            f.call('ProductStart', { build_guid: 1, product_id, count })
            const job = f.job()
            f.advance(job.seconds * count + 1)
            const entry = f.protocol.byName.get('CSProtoProductFinish')
            const packets = f.call('ProductFinish', { guid: 1, product_guids: [job.guid] })
            return f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload).reward.rewards
        }
        assert.equal(quantity(10000), 1)
        const paid = produce(710000)
        assert.equal(paid.filter((r) => r.itemtype === 13).length, 1)
        assert.equal(quantity(10000), 2)
        assert.equal(f.state().home.craftCounts[710000], 1)
        assert.equal(quantity(30051), 0)
        produce(720001, 5)
        assert.equal(quantity(30051), 6, 'five paid units leave room for just one extra')
        assert.equal(f.state().home.craftCounts[720001], 5)
        assert.equal(produce(600000).filter((r) => r.itemtype === 25 && r.itemid === 500025).length, 1)
    } finally {
        f.close()
    }
})

test('6110 reserves the home-level building allowance through completion and collection', () => {
    const f = fixture('current-building-allowance')
    try {
        const start = () => f.call('ProductStart', { build_guid: 1, product_id: 710000, count: 1 })
        const inventory = () => f.state().home.inventory.find((row) => row.build_id === 10000)
        assert.equal(f.state().home.level, 10)
        assert.equal(inventory().total_num, 1)
        const initial = f.state()
        assert.throws(start, limit)
        assert.deepEqual(f.state(), initial)
        f.edit((state) => {
            state.home.level = 15
        })
        start()
        const job = f.job()
        assert.throws(start, limit)
        f.call('ProductCancel', { guid: 1, product_guids: [job.guid] })
        assert.equal(f.bag(300000), 1000)
        start()
        f.advance(f.job().seconds)
        assert.throws(start, limit)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert.equal(inventory().total_num, 2)
        assert.equal(inventory().used_num, 1)
        assert.throws(start, limit)
        assert.equal(f.bag(300000), 985)
        assert.equal(f.bag(317001), 15)
    } finally {
        f.close()
    }
})

test('6110 refuses an owned saddle even without craft history and preserves paid work from before the grant', () => {
    const f = fixture('production-owned-saddle')
    try {
        const product_id = 600000
        const start = () => f.call('ProductStart', { build_guid: 1, product_id, count: 1 })
        const give = () => f.call('GMCommand', { command: Buffer.from('give 25 500025 1').toString('base64') })
        give()
        const before = structuredClone(f.state())
        assert.equal(before.home.craftCounts?.[product_id] ?? 0, 0)
        assert.throws(start, { code: ErrorCode.MountSaddleOverMaxNum })
        assert.deepEqual(f.state(), before)
        // Another source unlocks a different saddle while a paid job is pending.
        f.edit((s) => {
            s.home.technology.levels[33005] = { level: 1, lastTime: 0 }
        })
        f.call('ProductStart', { build_guid: 1, product_id: 600001, count: 1 })
        f.call('GMCommand', { command: Buffer.from('give 25 500039 1').toString('base64') })
        f.advance(f.job().seconds)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert.equal(f.state().mountSaddles.filter((id) => id === 500039).length, 1)
        assert.equal(f.state().home.craftCounts[600001], 1)
    } finally {
        f.close()
    }
})

test('6110 keeps finished but unclaimed units reserved and releases only canceled work', () => {
    const f = fixture('production-limited-building')
    try {
        const id = 1800008
        const start = (count) => f.call('ProductStart', { build_guid: 1, product_id: id, count })
        start(3)
        const first = f.job()
        assert.throws(() => start(1), limit)
        assert.equal(f.bag(3100013), 17)
        const ready = f.advance(first.seconds)
        assert.equal(f.formula(ready, id), 1)
        assert.equal(f.state().home.craftCounts?.[id] ?? 0, 0)
        const canceled = f.call('ProductCancel', { guid: 1, product_guids: [first.guid] })
        assert.equal(f.formula(canceled, id), 1)
        assert.equal(f.bag(3100013), 19)
        assert.throws(() => start(3), limit)
        start(2)
        const done = f.advance(f.job().seconds * 2)
        assert.equal(f.formula(done, id), 3)
        assert.throws(() => start(1), limit)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert.equal(f.state().home.craftCounts[id], 3)
        assert.equal(f.bag(3100009), 3)
        assert.throws(() => start(1), limit)
    } finally {
        f.close()
    }
})

test('11010 shares the recipe limit with 6110 and syncs 6102 on payout without double-counting output', () => {
    const f = fixture('production-limited-quick')
    try {
        const id = 1800004
        const quick = () => f.call('SimpleProductStart', { product_id: id, count: 1 })
        const build = () => f.call('ProductStart', { build_guid: 1, product_id: id, count: 1 })
        build()
        assert.throws(quick, limit)
        f.call('ProductCancel', { guid: 1, is_all: true })
        quick()
        assert.throws(build, limit)
        assert.throws(quick, limit)
        f.call('SimpleProductCancel', { u32: f.state().simpleProducts[0].guid })
        assert.equal(f.bag(3100012), 20)
        quick()
        const paid = f.advance(f.tables.find('products', id).time)
        assert.equal(f.formula(paid, id), 1)
        assert.equal(f.bag(3100005), 1)
        assert.equal(f.state().simpleProduced['3:3100005'], 1)
        assert.equal(f.state().home.craftCounts?.[id] ?? 0, 0)
        assert.throws(build, limit)
        assert.throws(quick, limit)
        assert.equal(f.bag(3100012), 17)
        const login = f.game.dispatch({}, f.frame('EnterGame', { open_id: 'production-limited-quick' }))
        assert.equal(f.formula(login, id), 1)
        assert.equal(f.bag(3100005), 1)
    } finally {
        f.close()
    }
})

test('6110 reserves the saddle output across different recipes until cancellation or claim', () => {
    const f = fixture('production-saddle-alias')
    try {
        f.edit((s) => {
            s.taskRecords = [...(s.taskRecords ?? []), { task_id: 206016, count: 1, time: 1 }]
            s.player.sbag_infos.items.push(...bagItems([{ itemid: 302001, itemnum: 40 }]))
            s.player.sbag_infos.items.find((i) => i.itemid === 317001).itemnum = 40
        })
        const start = (product_id) => f.call('ProductStart', { build_guid: 1, product_id, count: 1 })
        start(600017)
        const before = f.state()
        assert.throws(() => start(600007), { code: ErrorCode.MountSaddleOverMaxNum })
        assert.deepEqual(f.state(), before)
        f.call('ProductCancel', { guid: 1, product_guids: [f.job().guid] })
        start(600007)
        f.advance(f.job().seconds)
        assert.throws(() => start(600017), { code: ErrorCode.MountSaddleOverMaxNum })
        assert.equal(f.bag(302001), 20)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert.deepEqual(
            f.state().mountSaddles.filter((id) => id === 500022),
            [500022],
        )
    } finally {
        f.close()
    }
})

test('6110 reserves one saddle across workbenches without taking the second set of materials', () => {
    const f = fixture('production-saddle-limit')
    try {
        f.edit((state) => {
            state.home.builds.push({
                guid: 992952,
                build_id: 20231,
                build_type: 2,
                status: 1,
                locate: { block_id: 101, anchor: 7536750, direction: 0 },
            })
            state.player.sbag_infos.items.find((item) => item.itemid === 317001).itemnum = 40
        })
        const start = (build_guid, count = 1) => f.call('ProductStart', { build_guid, product_id: 600000, count })
        assert.throws(() => start(1, 2), { code: ErrorCode.HomeProductLimit })
        start(1)
        assert.throws(() => start(992952), limit)
        f.advance(f.job().seconds)
        f.call('ProductFinish', { guid: 1, is_all: true })
        assert(f.state().mountSaddles.includes(500025))
        assert.equal(f.state().mountSaddles.filter((id) => id === 500025).length, 1)
        assert.equal(f.state().home.craftCounts[600000], 1)
        assert.throws(() => start(992952), limit)
        assert.equal(f.bag(317001), 20)
    } finally {
        f.close()
    }
})
