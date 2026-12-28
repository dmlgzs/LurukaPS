import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { cookingRecipe } from '../src/cooking.js'
import { ErrorCode } from '../src/error-codes.js'
import { bagItems } from './helpers/valid-player-data.js'

const config = configuration(),
    tables = new Tables(config.tables)
function fixture(tableSet = tables) {
    let now = 1800000000,
        seq = 0
    const protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tableSet, { clock: () => now }),
        session = {}
    const call = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(session, { id: entry.id, seq: ++seq, payload: protocol.encode(entry.req, data) })
            .map((packet) => ({
                id: packet.id,
                data: protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
            }))
    }
    call('EnterGame', { open_id: 'production-reward-source' })
    store.transact(session.id, 0, (state) => {
        state.player.basic_info.lv = 6
        state.player.sbag_infos.items = bagItems([{ itemid: 300000, itemnum: 30 }])
    })
    call('HomeTechnologyLevelUp', { type: 1, subType: 11005 })
    return {
        protocol,
        store,
        session,
        call,
        state: () => store.load(session.id).state,
        advance: (seconds) => {
            now += seconds
        },
        edit: (callback) => store.transact(session.id, 0, callback),
        finish: () => call('ProductFinish', { guid: 1, is_all: true }).find((p) => p.id === 6111).data,
        start: () => call('ProductStart', { build_guid: 1, product_id: 302001, count: 3 }),
        close: () => store.close(),
    }
}
const stock = (state, id) =>
    state.player.sbag_infos.items.filter((i) => i.itemid === id).reduce((n, i) => n + i.itemnum, 0)

test('6111 uses table production source for partial and final workbench harvests without changing quantities', () => {
    const f = fixture()
    try {
        f.start()
        f.advance(3)
        const partial = f.finish()
        assert.equal(partial.reward.src, 37)
        assert.equal(partial.reward.rewards.find((i) => i.itemid === 350000).itemnum, 1)
        assert.equal(partial.reward.rewards.find((i) => i.itemid === 350000).display_items[0].itemnum, 1)
        assert.equal(stock(f.state(), 350000), 1)
        const before = f.state()
        assert.throws(() => f.finish(), { message: /No finished/, code: ErrorCode.HomeBuildFinishNone })
        assert.throws(() => f.call('ProductFinish', { guid: 1, product_guids: [999] }), {
            code: ErrorCode.ProductTakeNotEnough,
        })
        assert.throws(() => f.call('ProductFinish', { guid: 1, product_guids: [1, 1] }), {
            code: ErrorCode.HomeBuildInvalidReward,
        })
        assert.deepEqual(f.state(), before)
        f.advance(6)
        const final = f.finish()
        assert.equal(final.reward.src, 37)
        assert.equal(final.reward.rewards.find((i) => i.itemid === 350000).itemnum, 2)
        assert.equal(stock(f.state(), 350000), 3)
        assert.equal(f.state().home.craftCounts[302001], 3)
    } finally {
        f.close()
    }
})

test('queued cooking uses the same 6111 harvest source rather than a task or instantaneous cooking source', () => {
    const f = fixture()
    try {
        // The current request selects the recipe, not the final food ID.
        const recipe = cookingRecipe(tables, 1038),
            materials = recipe.requirements.map(({ count, choices }) => ({ item_id: choices[0], item_num: count }))
        f.edit((state) => {
            state.world.map_id = 701
            state.player.basic_info.lv = 45
            state.tasks = []
            state.taskRecords = tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            state.home.builds.push({
                guid: 18,
                build_id: 100011,
                build_type: 10,
                status: 1,
                locate: { block_id: 101, anchor: 6750237, direction: 0 },
                product: [],
            })
            for (const id of [22010, 22015, 22020])
                state.home.technology.levels[id] = { level: 1, lastTime: 0, isOpened: true }
            state.player.sbag_infos.items = materials.map((item, n) => ({
                itemid: item.item_id,
                itemnum: item.item_num * 2,
                itemtype: 3,
                guid: String(100 + n),
            }))
        })
        f.call('CookRequest', { build_guid: 18, cook_id: recipe.id, cook_count: 2, cook_material: materials })
        f.advance(recipe.product.time * 2)
        const out = f.call('ProductFinish', { guid: 18, is_all: true }).find((p) => p.id === 6111).data
        assert.equal(out.reward.src, 37)
        // Each serving has its own sealed quality in 1.0. Both must be grade 1.
        assert.deepEqual(
            out.reward.rewards.map((i) => [i.itemtype, i.itemid, i.itemnum]),
            [
                [3, 9004201, 1],
                [3, 9004201, 1],
            ],
        )
        assert.equal(stock(f.state(), 9004201), 2)
    } finally {
        f.close()
    }
})

test('missing production presentation source logs and still grants the earned workbench output', () => {
    const modified = Object.create(tables)
    modified.find = (name, id) => (name === 'reason_itemnum_change' && id === 37 ? undefined : tables.find(name, id))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-production-source-')),
        file = path.join(dir, 'warnings.jsonl'),
        old = process.env.LURUKAPS_REWARD_SOURCE_LOG,
        previous = console.warn,
        messages = []
    process.env.LURUKAPS_REWARD_SOURCE_LOG = file
    console.warn = (line) => messages.push(line)
    const f = fixture(modified)
    try {
        f.start()
        f.advance(9)
        assert.equal(f.finish().reward.src, undefined)
        assert.equal(stock(f.state(), 350000), 3)
        assert(messages.some((line) => line.includes('source_row_missing')))
        const record = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1))
        assert.equal(record.operation, 'productionFinish')
        assert.equal(record.source_id, 37)
        assert.equal(record.fallback, 'omit_src')
    } finally {
        f.close()
        console.warn = previous
        if (old === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = old
        // Keep the small temporary diagnostic artifact; never touch live data.
    }
})

test('6111 encoding failure rolls back output, craft progress and queue before a single successful retry', () => {
    const f = fixture()
    try {
        f.start()
        f.advance(9)
        const before = f.store.load(f.session.id),
            encode = f.protocol.encode.bind(f.protocol)
        f.protocol.encode = (name, data) => {
            if (name.endsWith('SCProductFinish')) throw Error('injected harvest packet failure')
            return encode(name, data)
        }
        assert.throws(() => f.finish(), /injected harvest packet failure/)
        assert.deepEqual(f.store.load(f.session.id), before)
        f.protocol.encode = encode
        assert.equal(f.finish().reward.src, 37)
        assert.equal(stock(f.state(), 350000), 3)
        assert.throws(() => f.finish(), { code: ErrorCode.HomeBuildFinishNone })
        assert.equal(stock(f.state(), 350000), 3)
    } finally {
        f.close()
    }
})

const cancel = (f) => f.call('ProductCancel', { guid: 1, product_guids: [1] }).find((p) => p.id === 6112).data
test('6112 marks mixed completed output and unfinished refunds with cancellation source, without counting refunded units', () => {
    const f = fixture()
    try {
        f.start()
        f.advance(3)
        const result = cancel(f)
        assert.equal(result.reward.src, 38)
        assert.equal(result.reward.rewards.find((i) => i.itemid === 350000).itemnum, 1)
        assert.equal(result.reward.rewards.find((i) => i.itemid === 300000).itemnum, 6)
        for (const row of result.reward.rewards) {
            assert.equal(row.display_items[0].itemnum, row.itemnum)
            assert.equal(row.sort_arg1, tables.find('common_item', row.itemid).rarity)
        }
        assert.equal(stock(f.state(), 350000), 1)
        assert.equal(stock(f.state(), 300000), 27)
        assert.equal(f.state().home.craftCounts[302001], 1)
        assert.equal(f.state().dailyActive.day.counts[15011], 1)
        const before = f.store.load(f.session.id)
        assert.throws(() => cancel(f), { code: ErrorCode.ProductCancelNotEnough })
        assert.deepEqual(f.store.load(f.session.id), before)
    } finally {
        f.close()
    }
})

test('6112 uses the same cancellation operation for entirely refunded and entirely completed batches', () => {
    for (const seconds of [0, 9]) {
        const f = fixture()
        try {
            f.start()
            f.advance(seconds)
            const result = cancel(f)
            assert.equal(result.reward.src, 38)
            assert.equal(stock(f.state(), 350000), seconds ? 3 : 0)
            assert.equal(stock(f.state(), 300000), seconds ? 21 : 30)
            assert.equal(f.state().home.craftCounts?.[302001] ?? 0, seconds ? 3 : 0)
            assert.deepEqual(f.state().home.productionJobs[1], [])
        } finally {
            f.close()
        }
    }
})

test('6112 failed packet encoding rolls back refunds and completed items before one successful retry', () => {
    const f = fixture()
    try {
        f.start()
        f.advance(3)
        const before = f.store.load(f.session.id),
            encode = f.protocol.encode.bind(f.protocol)
        f.protocol.encode = (name, data) => {
            if (name.endsWith('SCProductFinish')) throw Error('injected cancellation packet failure')
            return encode(name, data)
        }
        assert.throws(() => cancel(f), /injected cancellation packet failure/)
        assert.deepEqual(f.store.load(f.session.id), before)
        f.protocol.encode = encode
        assert.equal(cancel(f).reward.src, 38)
        assert.equal(stock(f.state(), 300000), 27)
        assert.equal(stock(f.state(), 350000), 1)
    } finally {
        f.close()
    }
})

test('missing cancellation source logs and does not prevent a full material refund', () => {
    const modified = Object.create(tables)
    modified.find = (name, id) => (name === 'reason_itemnum_change' && id === 38 ? undefined : tables.find(name, id))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-production-refund-source-')),
        file = path.join(dir, 'warnings.jsonl'),
        old = process.env.LURUKAPS_REWARD_SOURCE_LOG,
        previous = console.warn,
        messages = []
    process.env.LURUKAPS_REWARD_SOURCE_LOG = file
    console.warn = (line) => messages.push(line)
    const f = fixture(modified)
    try {
        f.start()
        assert.equal(cancel(f).reward.src, undefined)
        assert.equal(stock(f.state(), 300000), 30)
        assert.equal(f.state().home.craftCounts?.[302001] ?? 0, 0)
        assert(messages.some((line) => line.includes('source_row_missing')))
        const record = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1))
        assert.equal(record.operation, 'productionCancel')
        assert.equal(record.source_id, 38)
    } finally {
        f.close()
        console.warn = previous
        if (old === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = old
    }
})
