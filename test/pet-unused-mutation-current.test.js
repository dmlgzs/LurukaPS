import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import { readMutationCreditState, applyMutationCreditResult } from '../src/pet-mutation-state.js'
import { mutationPolicy } from '../src/pet-mutation-policy.js'
import { ErrorCode } from '../src/error-codes.js'

test('one owned pet unused mutation balance drives the current goal without summing pets or enabling runtime mutation', () => {
    const f = petModelFixture('pet-unused-mutation-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const model = achievementCatalogue(f.tables),
            row = model.byId.get(4020047),
            rule = model.rules.get(row.id)
        assert(rule.supported, 'KiboGeneNoUse current source is supported')
        assert.equal(row.param, 50)
        assert.equal(mutationPolicy().runtimeEnabled, false)
        assert(!f.game.handlers.has(f.protocol.byName.get('CSProtoUseMutationTimes').id))
        assert(!f.game.handlers.has(f.protocol.byName.get('CSProtoChoseMutation').id))
        const first = f.owned(500001)
        f.call('GMCommand', modelCommand('give', [5, first.config_id, 1]))
        const second = state().pets.find((p) => p.config_id === first.config_id && p.guid !== first.guid)
        assert(second)
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === first.guid).mutation_times = 25
            s.pets.find((p) => p.guid === second.guid).mutation_times = 25
        })
        const evaluate = (s) =>
            evaluateCurrentFinishCondition(rule.conditionProgram, { tables: f.tables, state: s, now: 1800000000 })
        assert.equal(evaluate(state()).value, 25, 'two25 balances are not one50 balance')
        assert.throws(
            () => f.call('AchievementReward', { u32: row.id }),
            (e) => e.code === ErrorCode.AchievementIsRunning,
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === first.guid).mutation_times = 49
        })
        assert.equal(evaluate(state()).value, 49)
        // Reuse the existing validated credit application at a private49 checkpoint.
        // This does not claim to replay a paid dungeon or enable the mutation UI.
        f.store.transact(f.session.id, 0, (s) => {
            const source = readMutationCreditState(f.tables, s, first.guid)
            assert.equal(source.status, 'eligible')
            const applied = applyMutationCreditResult(f.tables, s, first.guid, {
                token: source.token,
                credits: 50,
                remainder: source.remainder,
            })
            assert.equal(applied.status, 'applied')
        })
        assert.equal(evaluate(state()).value, 50)
        const before = structuredClone(state()),
            disk = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === notice && value.achievements.some((a) => a.id === row.id)) {
                intercepted = true
                throw Error('unused-mutation-goal-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('AchievementReward', { u32: row.id }), /unused-mutation-goal-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        const packets = f.call('AchievementReward', { u32: row.id })
        const synced = packets
            .filter((p) => p.id === 9900)
            .flatMap((p) => f.protocol.decode(notice, p.payload).achievements)
            .find((a) => a.id === row.id)
        assert.deepEqual(synced.count, [50])
        assert(BigInt(synced.finish_time) > 0n)
        assert(state().achievements.entries[row.id].claimed)
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === first.guid).mutation_times = 1
        })
        assert.equal(evaluate(state()).value, 25, 'the getter reads the current unused balance')
        f.call('AchievementReward', { u32: row.id })
        assert(state().achievements.entries[row.id].claimed)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(state().achievements.entries[row.id].value, 50)
        assert(state().achievements.entries[row.id].claimed)
        assert.equal(mutationPolicy().runtimeEnabled, false)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
