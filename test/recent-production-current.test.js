import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { recentProduction, rememberProduction } from '../src/recent-production.js'
import { productionWorkGameFixture } from './production-work-game-fixture.js'

test('recent production caps one building group across instances and preserves order when the original is stored', () => {
    const tables = new Tables(configuration().tables)
    const build = { guid: 7, build_id: 10000, build_type: 2, locate: {} }
    const other = { ...build, guid: 13 }
    const home = { builds: [build, other], craftCounts: { 302001: 20 } }
    assert.deepEqual(recentProduction(tables, home), [])
    const recipes = tables
        .get('products')
        .filter((r) => r.group === '1|20')
        .slice(0, 11)
    for (const row of recipes) rememberProduction(tables, home, build, row)
    rememberProduction(tables, home, other, recipes[1])
    const expected = [recipes[1], ...recipes.slice(2).reverse()].map((r) => r.id)
    const rows = recentProduction(tables, home)[0].products
    assert.deepEqual(
        rows.map((r) => r.product_id),
        expected,
    )
    assert.equal(rows[0].build_id, 13)
    assert.equal(rows[1].build_id, 7)
    home.builds = [other]
    assert.deepEqual(
        recentProduction(tables, home)[0].products,
        expected.map((product_id) => ({ product_id, build_id: 13 })),
    )
    home.builds = []
    assert.deepEqual(recentProduction(tables, home), [])
})

test('6110 accepted starts persist through cancellation and a v5 reopen, failed 6102 does not record', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recent-production-'))
    const f = productionWorkGameFixture('recent-production', {
        file: path.join(dir, 'fixture.sqlite'),
        layoutVersion: 5,
        productionWorkPolicy: configuration().productionWorkPolicy,
    })
    const products = (packets) =>
        packets
            .filter((p) => p.id === 6102)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(6102).rsp, p.payload).recent_products ?? [])
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, data) {
            if (type === this.byId.get(6102).rsp) throw Error('recent-production-rollback')
            return encode.call(this, type, data)
        }
        assert.throws(() => f.start(1), /recent-production-rollback/)
        f.protocol.encode = encode
        assert.equal(f.state().home.recentProduction, undefined)
        assert.equal(f.bag(300000), 1000)
        const expected = [{ type: 2, products: [{ product_id: 302001, build_id: 1 }] }]
        assert.deepEqual(products(f.start(1)), expected)
        assert.deepEqual(products(f.call('ProductCancel', { guid: 1, is_all: true })), expected)
        assert.equal(f.bag(300000), 1000)
        assert.deepEqual(products(f.restart()), expected)
    } finally {
        f.protocol.encode = encode
        f.close()
        assert.equal(path.dirname(dir), os.tmpdir())
        assert(path.basename(dir).startsWith('recent-production-'))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
