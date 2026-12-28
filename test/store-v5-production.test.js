import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { productionWorkGameFixture } from './production-work-game-fixture.js'
import { Game } from '../src/game.js'
import { Store } from '../src/store.js'
import { migrateStorage } from '../scripts/migrate-storage.mjs'
import policy from '../configs/production-work-policy.json' with { type: 'json' }

test('v4 paid production resumes offline in v5 and cannot be harvested twice across restarts', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-production-'))
    t.after(() => {
        for (const n of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, n))
        fs.rmdirSync(dir)
    })
    const src = path.join(dir, 'old.sqlite'),
        file = path.join(dir, 'new.sqlite'),
        open_id = 'work-v5'
    const f = productionWorkGameFixture(open_id, {
        file: src,
        layoutVersion: 4,
        satiety: 100,
        productionWorkPolicy: policy,
    })
    let due, paid
    try {
        f.start(2)
        const job = f.job()
        assert(job.workEpoch > 0)
        due = f.now() + job.seconds * job.count + 1
        paid = f.bag(300000)
        assert(paid < 1000)
    } finally {
        f.close()
    }
    await migrateStorage(src, file)
    const { tables, protocol } = f
    for (let pass = 0; pass < 2; pass++) {
        const store = new Store(file)
        try {
            const game = new Game(protocol, store, tables, { clock: () => due, productionWorkPolicy: policy })
            const session = {}
            let seq = 0
            function call(name, body) {
                const entry = protocol.byName.get('CSProto' + name)
                return game.dispatch(session, { id: entry.id, seq: ++seq, payload: protocol.encode(entry.req, body) })
            }
            if (!pass) assert.equal(store.dueHomes(due)[0]?.account_id, 1)
            call('EnterGame', { open_id })
            const stock = (id) =>
                store
                    .load(session.id)
                    .state.player.sbag_infos.items.filter((x) => x.itemid === id)
                    .reduce((n, x) => n + x.itemnum, 0)
            const harvest = () => call('ProductFinish', { guid: 1, is_all: true })
            if (!pass) {
                assert.equal(stock(350000), 0)
                assert.equal(store.load(session.id).state.home.productionJobs[1][0].workCompleted, 2)
                harvest()
            }
            assert.equal(stock(350000), 2)
            assert.equal(stock(300000), paid)
            assert.throws(harvest, /Invalid production selection|No finished/)
            assert.equal(stock(350000), 2)
            assert.equal(store.load(session.id).state.home.craftCounts[302001], 2)
        } finally {
            store.close()
        }
    }
})
