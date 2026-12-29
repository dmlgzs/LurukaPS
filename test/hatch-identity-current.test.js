import test from 'node:test'
import assert from 'node:assert/strict'
import { setupHatchWorker } from './hatching-workers-current-fixture.js'
import { createEggs, removePetEggs } from '../src/eggs.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { ErrorCode } from '../src/error-codes.js'
import { hatchProductReceipt, hatchSuccessProgress, recordHatchReceipt } from '../src/hatch-effects.js'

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
    const saved = structuredClone(f.state())
    assert.throws(() => f.call('ProductFinish', original.request), { code: ErrorCode.PetEggNotInHatchQueue })
    assert.deepEqual(f.state(), saved)
})

test('6111 recovers a paid reused egg without overwriting the first delivery or doubling its sixth-claim guarantee', (t) => {
    const f = setupHatchWorker('hatch-collided-receipts')
    t.after(() => f.close())
    const id = f.eggIds.at(-1),
        build = f.build().guid
    const original = claim(f, id)
    const first = structuredClone(f.state().hatchReceipts[build + ':' + id])
    const missingProof = structuredClone(f.state())
    assert.throws(
        () => recordHatchReceipt(missingProof, { ...first, productGuid: first.productGuid + 1, petGuid: '9000' }),
        { code: ErrorCode.GameConfig },
    )
    // Simulate an egg issued by the old allocator with the lost cursor.
    f.store.transact(f.session.id, 0, (s) => {
        const [egg] = createEggs(f.tables, s, 40003007, 1, () => 0)
        egg.guid = id
        s.nextEggGuid = id + 1
        s.hatchGuarantees = { version: 1, rules: { 4001: { misses: 5 } } }
    })
    f.game.rng = (max) => max - 1
    f.start(id)
    const job = f.jobs()[0]
    assert.notEqual(job.petId, 500609)
    assert.notEqual(job.guid, first.productGuid)
    f.advance(job.seconds)
    const req = { guid: build, product_guids: [first.productGuid, job.guid] }
    const before = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (name, ...args) {
            if (name === f.protocol.byId.get(6111).rsp) throw Error('second delivery rollback')
            return encode.call(this, name, ...args)
        }
        assert.throws(() => f.call('ProductFinish', req), /second delivery rollback/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.protocol.encode = encode
    }
    const rewards = f.call('ProductFinish', req).find((p) => p.id === 6111).data.reward.rewards
    assert.equal(rewards.length, 1)
    const [pet] = rewards
    assert.equal(pet.itemid, 500609)
    assert.notEqual(pet.guid, original.pet.guid)
    assert.equal(f.jobs().length, 0)
    const nextSession = {}
    f.game.dispatch(nextSession, f.frame('EnterGame', { open_id: 'hatch-collided-receipts' }))
    assert.equal(nextSession.id, f.session.id)
    const saved = structuredClone(f.state())
    assert.deepEqual(hatchProductReceipt(saved, build, first.productGuid), first)
    assert.equal(hatchProductReceipt(saved, build, job.guid).petGuid, pet.guid)
    assert.equal(saved.hatchGuarantees.rules[4001].misses, 0)
    assert.equal(saved.hatchSuccessProgress.count, 2)
    delete saved.hatchSuccessProgress
    assert.equal(hatchSuccessProgress(saved).count, 2)
    for (const request of [original.request, req]) {
        assert.throws(() => f.game.dispatch(nextSession, f.frame('ProductFinish', request)), {
            code: ErrorCode.PetEggNotInHatchQueue,
        })
    }
    assert.equal(f.state().hatchSuccessProgress.count, 2)
    assert.equal(f.state().pets.length, saved.pets.length)
    assert.equal(f.state().hatchGuarantees.rules[4001].misses, 0)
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
