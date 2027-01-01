import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { recordActiveProgress } from '../src/daily-active.js'
import { creditVersionPoints } from '../src/activity-version-points.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'

test('6600 grants one version point on crossing the daily threshold and 10405 uses the same counter', (t) => {
    const id = 300001,
        now = 1800000000
    const f = achievementFixture('version-active-points', ':memory:', {
        now,
        prepareTables(tables) {
            tables.cache.set('game', [...tables.get('game'), { title: 'VERSION_ACTIVITY_GAME_EVENT_MAX', value: '30' }])
            tables.cache.set('common_condition', [
                ...tables.get('common_condition'),
                { id: 81701, name: 'VersionActivityEventNumCum' },
            ])
            tables.cache.set('game_events', [
                ...tables.get('game_events'),
                { id, type: 300, condition: '12045#106013#19', systemId: id, show: 1 },
            ])
            tables.cache.set('game_events_reward', [
                ...tables.get('game_events_reward'),
                ...[5, 30].map((para) => ({
                    id: id * 100 + para,
                    groupId: id,
                    finishCondition: `81701|${id}|100|${para}`,
                    para,
                    dropId: '640000',
                    reward: '',
                })),
            ])
        },
    })
    t.after(() => f.store.close())
    const { tables, game } = f
    f.store.transact(f.session.id, 0, (s) => {
        s.taskRecords = [106010, 106013].map((task_id) => ({ task_id, count: 1, time: now - 10 }))
        game.systemUnlocks.prepare(s)
        for (const [kind, n] of [
            [11006, 200],
            [13109, 1],
            [12002, 30],
            [15007, 1],
        ])
            recordActiveProgress(tables, s, kind, n, now)
        game.activities.entry(s, id).versionPoints = { points: 4, day: s.dailyActive.day.key - 1 }
    })
    const claim = (...u32s) => f.call('GetActiveReward', { u32s })
    const points = () => f.state().activities[id].versionPoints.points
    claim(1, 2, 6)
    assert.equal(points(), 4)
    const reward = () => f.call('ActivityReward', { activity_id: id, reward_id_list: [id * 100 + 5] })
    assert.throws(reward, /conditions not complete/)
    const packets = claim(7)
    const activity = f.protocol
        .decode('ActivitySync', packets.find((p) => p.id === 10400).payload)
        .activitys.find((a) => a.id === id)
    assert.deepEqual(
        activity.rewards.map((r) => [r.val, r.state]),
        [
            [5, 1],
            [5, 0],
        ],
    )
    claim(7, 8)
    assert.equal(points(), 5)
    const money = () => f.state().player.basic_info.diamond
    const old = money()
    reward()
    reward()
    assert.equal(money(), old + 30)
    const sync = (rewards) => game.packet(10400, { activitys: [{ id, rewards }] })
    const trace = [
        ...f.entryPackets,
        sync([
            { id: id * 100 + 5, state: 2, val: 5 },
            { id: id * 100 + 30, state: 0, val: 13 },
        ]),
        sync([{ id: id * 100 + 5, state: 2, val: 5 }]),
    ]
    const capture = readCapture(f.protocol, officialCapture(f.protocol, trace).join('\n'))
    const imported = captureState({ tables, game, capture, openId: 'captured-event-points', now }).state.activities[id]
    assert.deepEqual(imported.versionPoints, { points: 13, day: null })
    assert.deepEqual(imported.claims, [id * 100 + 5])
    const state = structuredClone(f.state())
    const c = { activityCatalog: game.activities, state, now: now + 86400, pushBefore: () => {} }
    const day = { key: state.dailyActive.day.key + 1, active: 120 }
    state.activities[id].versionPoints.points = 29
    creditVersionPoints(c, 80, day)
    creditVersionPoints(c, 80, day)
    assert.equal(state.activities[id].versionPoints.points, 30)
})
