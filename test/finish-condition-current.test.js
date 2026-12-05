import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFinishCondition } from '../src/finish-condition-parser.js'
import { compileFinishCondition, evaluateFinishCondition } from '../src/finish-condition-engine.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import { compilePeriodCounterSource, readPeriodCounterSource } from '../src/period-counter-condition-source.js'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { createCustomOrnaments } from '../src/ornaments.js'
import { ErrorCode } from '../src/error-codes.js'

test('shared finish grammar caches immutable syntax and short-circuits only supported sources with three-valued truth', () => {
    const text = '1|7|5 || 2#9#1 && 3|8|1',
        ast = parseFinishCondition(text),
        resolve = (t) => ([1, 2, 3].includes(t[0]) ? { target: t.at(-1) } : null),
        program = compileFinishCondition(text, { scope: 'test', target: 1, resolve })
    assert.strictEqual(parseFinishCondition(text), ast)
    assert(Object.isFrozen(ast) && Object.isFrozen(ast.left.tokens))
    assert.equal(ast.type, 'or')
    assert.equal(ast.right.type, 'and')
    const reads = [],
        read = (leaf) => {
            reads.push(leaf.tokens[0])
            return leaf.tokens[0] === 1 ? 5 : null
        }
    assert.equal(evaluateFinishCondition(program, read).complete, true)
    assert.deepEqual(reads, [1], 'known true OR must not scan unrelated sources')
    const grouped = compileFinishCondition('(1|7|5 || 2#9#1) && 3|8|1', { scope: 'test', target: 1, resolve })
    assert.equal(evaluateFinishCondition(grouped, read).complete, null)
    assert.equal(evaluateFinishCondition(grouped, (l) => (l.tokens[0] === 3 ? null : 0)).complete, false)
    assert.equal(compileFinishCondition('1#7#5 || 99#1', { scope: 'test', target: 1, resolve }).supported, false)
    assert.equal(parseFinishCondition('1|'), null)
    assert.equal(parseFinishCondition('1#4294967296'), null)
    assert.equal(parseFinishCondition('('.repeat(17) + '1' + ')'.repeat(17)), null)
})

test('compiled programs cache configuration only; scoped batches deduplicate reads and isolate daily, weekly and reset windows', () => {
    const tables = { get: () => [], find: () => undefined },
        context = { scope: 'daily', taskType: 1, target: 1, resolveScoped: compilePeriodCounterSource },
        program = compileCurrentFinishCondition(tables, '12001#1', context),
        facts = new Map(),
        state = { player: { basic_info: { id: 17 } } }
    assert(program.supported)
    assert.strictEqual(compileCurrentFinishCondition(tables, '12001#1', context), program)
    let reads = 0
    const readScoped = (c, l) => {
            reads++
            return readPeriodCounterSource(c, l)
        },
        evaluate = (p, taskType, period, memo = facts) =>
            evaluateCurrentFinishCondition(p, { tables, state, facts: memo, taskType, period, readScoped })
    const day = { key: 100, counts: { 12001: 1 } }
    assert.equal(evaluate(program, 1, day).complete, true)
    assert.equal(evaluate(program, 1, day).complete, true)
    assert.equal(reads, 1)
    const week = compileCurrentFinishCondition(tables, '12001#1', { ...context, taskType: 2 })
    assert.notStrictEqual(week, program)
    assert.equal(evaluate(week, 2, { key: 100, counts: {} }).complete, false)
    assert.equal(evaluate(program, 1, { key: 101, counts: {} }).complete, false)
    day.counts[12001] = 0
    assert.equal(evaluate(program, 1, day, new Map()).complete, false, 'a new observation reads current state')
    assert.equal(reads, 4)
})

test('current cultivation rewards and achievements share current-ending semantics; real five-slot wear completes the previously disconnected quality source atomically', () => {
    const f = achievementFixture('finish-condition-current'),
        now = 1800000000
    const state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.tasks = []
            s.player.basic_info.lv = 30
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        const activity = f.tables.get('game_events').find((r) => r.type === 60 && r.systemId === 60001),
            endings = [
                ...new Set(
                    f.tables
                        .get('game_events_cul_end')
                        .filter((r) => r.systemId === activity.systemId)
                        .map((r) => r.endingId),
                ),
            ],
            reward = f.tables
                .get('game_events_reward')
                .find((r) => r.groupId === activity.id && r.finishCondition === `80003|${activity.systemId}|2`),
            goal = f.tables.get('achievement').find((r) => r.finishCondition === `80003#${activity.systemId}#5`)
        assert(activity && reward && goal && endings.length >= 5)
        const starting = f.tables.get('game_events_cul_starting').find((r) => r.systemId === activity.systemId)
        // Use the existing admitted start contract, not a synthesized growup record.
        f.call('ActivityGrowUpStartSelectReq', {
            activity_id: activity.id,
            starting_id: starting?.startingId ?? 101,
            select_assist_char_ids: [],
        })
        const retired = 4294967295
        assert(!endings.includes(retired))
        const book = (ids) =>
            f.store.transact(f.session.id, 0, (s) => {
                s.activities[activity.id].growup.end_data.complete_end = ids.map((id) => ({
                    id,
                    top_rating: '1',
                    attrs: [],
                    chrs: [],
                    trails: [],
                }))
            })
        book([endings[0], endings[0], retired])
        assert.equal(f.game.activities.condition(reward.finishCondition, state(), activity.id, undefined, now), 1)
        const ach = compileCurrentFinishCondition(f.tables, goal.finishCondition, {
            scope: 'achievement',
            target: goal.param,
        })
        assert.equal(evaluateCurrentFinishCondition(ach, { tables: f.tables, state: state(), now }).rawValue, 1)
        assert.throws(() => f.call('ActivityReward', { activity_id: activity.id, reward_id_list: [reward.id] }), {
            code: ErrorCode.InvalidArgument,
        })
        book([...endings.slice(0, 5), retired])
        f.call('ActivityReward', { activity_id: activity.id, reward_id_list: [reward.id] })
        f.call('AchievementReward', { u32: goal.id })
        const terminal = structuredClone(state().achievements.entries[goal.id])
        book([retired])
        f.call('AchievementReward', { u32: goal.id })
        assert.deepEqual(state().achievements.entries[goal.id], terminal)
        assert.equal(state().activities[activity.id].growup.end_data.complete_end[0].id, retired)
        assert(state().activities[activity.id].claims.includes(reward.id))

        const quality = f.tables.get('achievement').find((r) => r.finishCondition === '12275#4#5#1'),
            worn = []
        let hero
        f.store.transact(f.session.id, 0, (s) => {
            hero = s.player.group_mgrs.find((m) => m.type === 1).groups[0].control
            s.ornaments = []
            for (const h of s.player.heros_info.heros) h.oguid = Array(5).fill(0)
            for (let slot = 1; slot <= 5; slot++) {
                const custom = f.tables.get('accessory_customed').find((r) => {
                    const item = f.tables.find('accessory', r.accessoryId)
                    return item?.rarity === 4 && item.type === slot && !r.grade
                })
                assert(custom)
                worn.push(createCustomOrnaments(f.tables, s, custom.id, 1, () => 0)[0].guid)
            }
        })
        for (const ornament_guid of worn.slice(0, -1)) f.call('MoveOrnament', { hero_id: hero, ornament_guid })
        assert.throws(() => f.call('AchievementReward', { u32: quality.id }), { code: ErrorCode.AchievementIsRunning })
        const before = state(),
            disk = sql(),
            packet = f.game.packet
        let intercepted = false
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoAchievementSync') {
                intercepted = true
                throw Error('finish-quality-codec')
            }
            return packet.call(this, name, ...args)
        }
        try {
            assert.throws(
                () => f.call('MoveOrnament', { hero_id: hero, ornament_guid: worn.at(-1) }),
                /finish-quality-codec/,
            )
            assert(intercepted)
            assert.deepEqual(state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.game.packet = packet
        }
        f.call('MoveOrnament', { hero_id: hero, ornament_guid: worn.at(-1) })
        assert.equal(state().achievements.entries[quality.id].value, 1)
        assert(state().achievements.entries[quality.id].finishTime > 0)
        f.call('AchievementReward', { u32: quality.id })
        assert.equal(state().achievements.entries[quality.id].claimed, true)
    } finally {
        f.store.close()
    }
})
