import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { base } from '../src/config.js'
import { Store } from '../src/store.js'

function fixture(t) {
    fs.mkdirSync(path.join(base, 'data'), { recursive: true })
    const dir = fs.mkdtempSync(path.join(base, 'data/runtime-'))
    const file = path.join(dir, 'player.sqlite')
    const store = new Store(file, { flushIntervalMs: 60000 })
    t.after(() => {
        if (store.db.open) store.close()
        for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name))
        fs.rmdirSync(dir)
    })
    const { id } = store.login('owner', () => ({ n: 0 }))
    return { store, id, file, disk: () => JSON.parse(store.playerById.get(id).state) }
}
test('damage element attribution survives flush and relogin but not a process restart', async (t) => {
    const { store, id, file, disk } = fixture(t)
    const put = (n, options) =>
        store.transact(
            id,
            1,
            (s) => {
                s.combat = {
                    map_id: 100,
                    runtimeEpoch: 5,
                    entities: { enemy: { hp: 5 } },
                    breakDamageElements: { uid: { generation: n } },
                    serverBreakHurtReceipts: { done: true },
                    hurt_receipts: { scope: 'x' },
                }
            },
            options,
        )
    put(1)
    assert.equal(disk().combat.breakDamageElements, undefined)
    put(2, { defer: true })
    const first = store.flushDeferred()
    put(3, { defer: true })
    await first
    assert.equal(store.load(id).state.combat.breakDamageElements.uid.generation, 3)
    store.flushPending()
    assert.equal(disk().combat.breakDamageElements, undefined)
    const read = () => store.login('owner').state.combat.breakDamageElements.uid.generation
    assert.equal(read(), 3)
    assert.throws(
        () =>
            store.transact(id, 2, (s) => {
                s.combat.breakDamageElements.uid.generation = 99
                throw Error('rollback')
            }),
        /rollback/,
    )
    assert.equal(read(), 3)
    put(4, { defer: true, persistWhen: () => true })
    assert.equal(read(), 4)
    store.close()
    const reopened = new Store(file)
    try {
        const c = reopened.load(id).state.combat
        assert.equal(c.breakDamageElements, undefined)
        assert.equal(c.entities.enemy.hp, 5)
        assert(c.serverBreakHurtReceipts.done)
        assert.equal(c.hurt_receipts.scope, 'x')
    } finally {
        reopened.close()
    }
})
