import test from 'node:test'
import { ErrorCode } from '../src/error-codes.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import assert from 'node:assert/strict'
import { setupHatchWorker } from './hatching-workers-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { constrainedEggPools } from '../src/egg-pools.js'
import { hatchGuaranteeRule, planHatchGuarantee } from '../src/hatch-guarantees.js'

test('current six-claim hatch guarantee preserves queued outcomes, counts successful claims, rolls back and resets', () => {
    const f = setupHatchWorker('six-claim-hatch-current'),
        originalEncode = f.protocol.encode
    try {
        const eggId = 40003007,
            target = 500609
        let eggIds
        f.store.transact(f.session.id, 0, (state) => {
            const rewards = grantRewards(
                f.tables,
                state,
                [
                    { itemtype: 14, itemid: eggId, itemnum: 8 },
                    { itemtype: 3, itemid: 1000001, itemnum: 20 },
                ],
                0,
                { randomInt: () => 0 },
            )
            eggIds = rewards.filter((r) => r.itemtype === 14).map((r) => Number(r.guid))
        })
        f.game.rng = (max) => max - 1
        const counter = () => f.state().hatchGuarantees?.rules[4001]?.misses ?? 0
        const rewardsOf = (packets) => packets.find((packet) => packet.id === 6111).data.reward.rewards
        f.start(eggIds[0])
        const cancelled = f.jobs().find((job) => job.eggGuid === eggIds[0]),
            base = cancelled.petId
        assert.notEqual(base, target)
        f.call('ProductCancel', { guid: f.build().guid, product_guids: [cancelled.guid] })
        assert.equal(counter(), 0)
        assert.equal(f.state().eggOutcomes[eggIds[0]], base)
        f.game.rng = () => 0
        f.start(eggIds[0])
        assert.equal(
            f.jobs().find((job) => job.eggGuid === eggIds[0]).petId,
            base,
            'cancel/restart never rerolls the ordinary species',
        )
        f.game.rng = (max) => max - 1
        for (let i = 0; i < 6; i++) {
            if (i) f.start(eggIds[i])
            const job = f.jobs().find((row) => row.eggGuid === eggIds[i])
            assert.notEqual(job.petId, target)
            assert.equal(counter(), i, 'queued work does not consume the guarantee')
            f.advance(job.seconds)
            assert.equal(counter(), i, 'finished but unclaimed work does not consume it')
            const request = { guid: f.build().guid, product_guids: [job.guid] },
                frame = f.frame('ProductFinish', request)
            if (i === 5) {
                const before = f.state(),
                    sql = f.raw().sql,
                    response = f.protocol.byId.get(6111).rsp
                f.protocol.encode = function (name, data) {
                    if (name === response) throw Error('sixth hatch encode failure')
                    return originalEncode.call(this, name, data)
                }
                assert.throws(() => f.dispatch(frame), /sixth hatch encode failure/)
                f.protocol.encode = originalEncode
                assert.deepEqual(f.state(), before)
                assert.deepEqual(f.raw().sql, sql)
            }
            const packets = f.dispatch(frame),
                [reward] = rewardsOf(packets)
            assert.equal(reward.itemtype, 5)
            assert.equal(reward.itemid, i === 5 ? target : job.petId)
            assert(f.state().pets.some((pet) => pet.guid === reward.guid && pet.config_id === reward.itemid))
            assert.equal(counter(), i === 5 ? 0 : i + 1)
            const receipt = f.state().hatchReceipts[f.build().guid + ':' + eggIds[i]]
            assert.equal(receipt.guarantee.rule_id, 4001)
            assert.equal(receipt.guarantee.forced, i === 5)
            assert.equal(receipt.petId, reward.itemid)
            const petCount = f.state().pets.length
            assert.throws(() => f.call('ProductFinish', request), { code: ErrorCode.PetEggNotInHatchQueue })
            assert.equal(f.state().pets.length, petCount, 'fresh receipt retry never adds a second pet')
            assert.equal(counter(), i === 5 ? 0 : i + 1)
        }
        // A natural target resets the same rule before the hard guarantee.
        f.start(eggIds[6])
        let job = f.jobs().find((row) => row.eggGuid === eggIds[6])
        f.advance(job.seconds)
        f.call('ProductFinish', { guid: f.build().guid, product_guids: [job.guid] })
        assert.equal(counter(), 1)
        f.game.rng = () => 0
        f.start(eggIds[7])
        job = f.jobs().find((row) => row.eggGuid === eggIds[7])
        assert.equal(job.petId, target)
        f.advance(job.seconds)
        f.call('ProductFinish', { guid: f.build().guid, product_guids: [job.guid] })
        assert.equal(counter(), 0)
        // Independent rule and malformed saved counter checks are pure policy
        // boundaries, not seven-egg gameplay or future-version simulations.
        const rule = hatchGuaranteeRule(f.tables, constrainedEggPools(f.tables, 40003008))
        assert.equal(planHatchGuarantee(f.state(), rule, rule.targets[0].id, () => 0).misses_before, 0)
        const invalid = structuredClone(f.state())
        invalid.hatchGuarantees.rules[4001] = null
        assert.throws(
            () =>
                planHatchGuarantee(
                    invalid,
                    hatchGuaranteeRule(f.tables, constrainedEggPools(f.tables, eggId)),
                    target,
                    () => 0,
                ),
            /Invalid saved hatch guarantee counter/,
        )
        const saved = f.state()
        f.game.dispatch(
            { token: f.session.token },
            f.frame('EnterGame', { open_id: 'six-claim-hatch-current', reconnect: true }),
        )
        assert.deepEqual(f.state().hatchGuarantees, saved.hatchGuarantees)
        assert.deepEqual(JSON.parse(f.raw().sql.state).hatchGuarantees, saved.hatchGuarantees)
    } finally {
        f.protocol.encode = originalEncode
        f.close()
    }
})

test('the guarantee count comes from its table row, and every obtainable egg has a usable rule', () => {
    const eggId = 40003007,
        tables = new Tables(configuration().tables),
        own = hatchGuaranteeRule(tables, constrainedEggPools(tables, eggId))
    const shorter = new Tables(configuration().tables)
    shorter.cache.set(
        'egg_guarantee',
        tables.get('egg_guarantee').map((row) => (row.guaranteeId === own.id ? { ...row, guaranteeCount: 3 } : row)),
    )
    const rule = hatchGuaranteeRule(shorter, constrainedEggPools(shorter, eggId)),
        target = rule.targets[0].id,
        other = [...rule.allowed].find((id) => !rule.targets.some((row) => row.id === id))
    assert.equal(rule.limit, 3)
    const hatch = (misses) =>
        planHatchGuarantee({ hatchGuarantees: { version: 1, rules: { [rule.id]: { misses } } } }, rule, other, () => 0)
            .pet_id
    assert.deepEqual([hatch(0), hatch(1), hatch(2)], [other, other, target])
    for (const egg of tables.get('pet_egg'))
        // 59999xxx are the client's own test eggs and 50002005 has no species pool.
        if (egg.id < 59999000 && egg.id !== 50002005) hatchGuaranteeRule(tables, constrainedEggPools(tables, egg.id))
})
