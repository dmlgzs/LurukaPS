import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import { readDraftField } from '../src/dirty-rows.js'
import { queryDraft } from '../src/query-draft.js'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { addGrowupCounter } from '../src/growup-counters.js'
import { ErrorCode } from '../src/error-codes.js'

test('current cultivation counter conditions share accumulated facts without copying activities or retaining player values', () => {
    const tables = new Tables(configuration().tables),
        compile = (text, scope = 'event-reward', activityId = 60002) =>
            compileCurrentFinishCondition(tables, text, { scope, ...(scope === 'event-reward' ? { activityId } : {}) }),
        base = {
            activities: {
                60002: {
                    growup: {
                        // Accumulated counters survive the absence of a current run.
                        cur_starting_id: 0,
                        cond_accum_data: { rest_count: 20, event_step_count: 30 },
                        cond_round_data: { train_count: [{ key: 1, value: 999 }], rest_count: 999 },
                    },
                },
                60001: { growup: { cond_accum_data: { rest_count: 999 } } },
            },
        }
    let reads = 0
    const train = [
        { key: 1, value: 24 },
        { key: 2, value: 1 },
    ]
    Object.defineProperty(base.activities[60002].growup.cond_accum_data, 'train_count', {
        enumerable: true,
        get: () => {
            reads++
            return train
        },
    })
    const draft = queryDraft(base),
        state = draft.state,
        before = readDraftField(state, 'activities'),
        facts = new Map(),
        evaluate = (text, sharedFacts = facts) =>
            evaluateCurrentFinishCondition(compile(text), { tables, state, facts: sharedFacts })
    assert.equal(evaluate('80013|60002|0|25').complete, true)
    assert.equal(evaluate('80013|60002|0|100').rawValue, 25)
    assert.equal(evaluate('80013|60002|1|25').rawValue, 24)
    assert.equal(reads, 1, 'one accumulation pass serves thresholds and selected training types')
    assert.equal(evaluate('80014|60002|20').rawValue, 20)
    assert.equal(evaluate('80015|60002|30').rawValue, 30)
    assert.equal(readDraftField(state, 'activities'), before, 'readers do not open an editable activity domain')
    assert.equal(draft.borrowed('activities'), true)
    train[0].value++
    assert.equal(evaluate('80013|60002|1|25', new Map()).complete, true, 'new observation reads changed counters')
    assert.equal(reads, 2)
    assert.equal(compile('80013|60002|999999|1').supported, false)
    assert.equal(compile('80013|60002|0').supported, false)
    assert.equal(compile('80014|60001|20').supported, false, 'parent activity cannot borrow another system')
    const lifetime = compile('80014#60002#20', 'achievement', undefined)
    assert.equal(evaluateCurrentFinishCondition(lifetime, { tables, state }).rawValue, 20)
    base.activities[60002].growup.cond_accum_data.rest_count = -1
    assert.throws(() => evaluate('80014|60002|20', new Map()), { code: ErrorCode.GameConfig })
    train.push({ key: 1, value: 1 })
    assert.throws(() => evaluate('80013|60002|0|25', new Map()), { code: ErrorCode.GameConfig })
})

test('current10405 claims accumulated training rest and travel rewards once with rollback and persisted counters', () => {
    const dir = fs.mkdtempSync(path.resolve('../work/growup-counter-rewards-current-')),
        f = qualifiedGrowupFixture('growup-counter-rewards-current', 201, 0, path.join(dir, 'private.sqlite')),
        activity = 60002,
        rows = f.tables
            .get('game_events_reward')
            .filter((row) => ['80013|60002|0|25', '80014|60002|20', '80015|60002|30'].includes(row.finishCondition)),
        state = () => f.state(),
        saved = () => committedPlayer(f.store, f.session.id),
        claim = () => f.call('ActivityReward', { activity_id: activity, reward_id_list: rows.map((row) => row.id) })
    const encode = f.protocol.encode
    try {
        assert.equal(rows.length, 3)
        if (f.store.layoutVersion === 5) f.store.setOnline(f.session.id, true, f.session.token)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted current accumulation checkpoint, not a replay of 25 days.
            const g = s.activities[activity].growup
            g.cond_accum_data = {
                train_count: [{ key: 1, value: 24 }],
                rest_count: 19,
                event_step_count: 29,
            }
            g.cond_round_data = { train_count: [{ key: 1, value: 99 }], rest_count: 99 }
        })
        assert.throws(claim, { code: ErrorCode.InvalidArgument })
        f.call('ActivityGrowUpTrainReq', { activity_id: activity, train_option_id: 1 })
        assert.equal(f.entry().growup.cond_accum_data.train_count.find((row) => row.key === 1).value, 25)
        f.store.transact(f.session.id, 0, (s) => {
            // Exercise the existing producers used after a successful rest and
            // a selected event step; no action history is rescanned or invented.
            const g = s.activities[activity].growup
            addGrowupCounter(g, 'rest_count')
            addGrowupCounter(g, 'event_step_count')
        })
        const before = structuredClone(state()),
            beforeDisk = saved(),
            schema = f.protocol.byName.get('CSProtoActivityReward').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema) {
                intercepted = true
                throw Error('counter-reward-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(claim, /counter-reward-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), beforeDisk)
        claim()
        const completed = structuredClone(state()),
            durable = saved()
        assert(rows.every((row) => completed.activities[activity].claims.includes(row.id)))
        assert.deepEqual(durable.persisted.activities[activity].claims, completed.activities[activity].claims)
        assert.deepEqual(
            durable.persisted.activities[activity].growup.cond_accum_data,
            completed.activities[activity].growup.cond_accum_data,
        )
        claim()
        assert.deepEqual(state().bag, completed.bag, 'a new successful retry does not grant rewards twice')
        assert.deepEqual(state().activities[activity].claims, completed.activities[activity].claims)
        assert(!state().activities[activity].claims.includes(600020102), '100-training reward remains incomplete')
    } finally {
        f.protocol.encode = encode
        f.store.close()
        assert(fs.realpathSync(dir).startsWith(fs.realpathSync('../work') + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
