import test from 'node:test'
import assert from 'node:assert/strict'
import { setupHatchWorker } from './hatching-workers-current-fixture.js'
import { createEggs, removePetEggs } from '../src/eggs.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { ErrorCode } from '../src/error-codes.js'

const eggId = 20004001
function claim(f, egg) {
    f.start(egg)
    const job = f.jobs().find((r) => r.eggGuid === egg)
    f.advance(job.seconds)
    const request = { guid: f.build().guid, product_guids: [job.guid] }
    const reward = f.call('ProductFinish', request).find((p) => p.id === 6111).data.reward
    assert.equal(reward.rewards.length, 1)
    return { request, pet: reward.rewards[0] }
}

test('6506 after losing the egg cursor does not recycle a completed egg or block 6111', (t) => {
    const f = setupHatchWorker('hatch-missing-egg-cursor')
    t.after(() => f.close())
    const first = f.eggIds.at(-1)
    const original = claim(f, first)
    const before = structuredClone(f.state().hatchReceipts)
    f.store.transact(f.session.id, 0, (s) => {
        delete s.nextEggGuid
    })
    const next = Number(f.grant([{ itemtype: 14, itemid: eggId, itemnum: 1 }])[0].guid)
    assert.ok(next > first)
    const result = claim(f, next)
    assert.notEqual(original.pet.guid, result.pet.guid)
    const key = f.build().guid + ':' + first
    assert.deepEqual(f.state().hatchReceipts[key], before[key])
    assert.equal(f.jobs().length, 0)
    assert.deepEqual(f.call('ProductFinish', original.request).find((p) => p.id === 6111).data.reward.rewards, [])
})

test('egg allocation reserves ranch eggs and terminal removals and rejects exhausted IDs before draws', () => {
    const tables = new Tables(configuration().tables)
    const s = { petEggs: [{ guid: 4 }], nextEggGuid: 1, home: { ranches: { 201: { eggs: [{ guid: 9 }] } } } }
    const [next] = createEggs(tables, s, eggId, 1, () => 0)
    assert.equal(next.guid, 10)
    delete s.nextEggGuid
    removePetEggs(s, new Set(['10']))
    assert.equal(s.nextEggGuid, 11)
    s.hatchReceipts = { '18:4294967295': { eggGuid: 0xffffffff } }
    const before = structuredClone(s)
    assert.throws(() => createEggs(tables, s, eggId, 1, () => assert.fail('unexpected draw')), {
        code: ErrorCode.GameConfig,
    })
    assert.deepEqual(s, before)
})
