import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

function query(f, id, request) {
    const entry = f.protocol.byId.get(id)
    const packets = f.call(entry.name.slice('CSProto'.length), request)
    assert.deepEqual(
        packets.map((p) => p.id),
        [id],
    )
    return f.protocol.decode(entry.rsp, packets[0].payload)
}
function readOnly(f, fn) {
    const transact = f.store.transact
    f.game.queryReadOptimization = true
    f.store.transact = () => assert.fail('ordinary list query started a transaction')
    try {
        return fn()
    } finally {
        f.store.transact = transact
    }
}

test('18054 reads diamond tabs once in client order, preserving the 18030 purchase and reset view', () => {
    const f = achievementFixture('mall-batch-diamond')
    try {
        const ids = f.tables
            .get('mall_shop')
            .filter((row) => row.goodsList)
            .map((row) => row.shopId)
            .reverse()
        assert.ok(ids.includes(201) && ids.includes(401))
        const old = ids.map((diamond_shop_id) => query(f, 18030, { diamond_shop_id }))
        const batch = (diamond_shop_id_list) => query(f, 18054, { diamond_shop_id_list }).diamond_shop_list
        const rows = readOnly(f, () => batch([...ids, ids[0]]))
        assert.deepEqual(rows, old)
        assert(
            rows.every((row) => row.diamond_goods_list.length && row.diamond_goods_list.every((g) => !g.is_pay_goods)),
        )
        assert.deepEqual(batch([]), [])
        const mixed = batch([0, 201, 999999])
        assert.deepEqual(
            mixed[1],
            old.find((r) => r.diamond_shop_id === 201),
        )
        for (const row of [mixed[0], mixed[2]]) {
            assert.equal(row.errcode, ErrorCode.MallShopNotExist)
            assert.deepEqual(row.diamond_goods_list, [])
        }
    } finally {
        f.store.close()
    }
})
