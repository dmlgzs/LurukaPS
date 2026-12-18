import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { recordCultTrialResult } from '../src/cult-trial.js'
import { ErrorCode } from '../src/error-codes.js'

test('actual10410/10437/9100 enters the current no-point cultivation scene and returns from an accepted examination', () => {
    const f = qualifiedGrowupFixture('growup-actual-entry')
    try {
        const map = f.game.activities.growup.config(60002).sceneID
        assert(!f.tables.get('world_borthpos').some((point) => point.cityId === map))
        assert.equal(f.state().world.map_id, map)
        assert.equal(f.state().world.point_id, 0)
        assert.deepEqual(f.state().world.pos, { x: 0, y: 0, z: 0 })
        const history = structuredClone(f.state().worldHistory)
        assert(history.length > 0)
        f.call('EnterWorldMap', { map_id: map, point_id: 0, reconnect: true })
        assert.deepEqual(f.state().worldHistory, history)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growup.cur_growup_trail_stage = 1
        })
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: 111 })
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: 111 })
        assert.throws(
            () => f.call('EnterWorldMap', { map_id: map, point_id: 0 }),
            (error) => error.code === ErrorCode.ActivityGrowUpInvalidStage,
        )
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.cultTrial, {
                battle_complete: true,
                star: 3,
                score: 6000,
                score_rate: 10000,
                status: 3,
                end_time: 1800000000,
            })
            recordCultTrialResult(f.tables, s, 1800000000)
        })
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 111 })
        f.call('EnterWorldMap', { map_id: map, point_id: 0 })
        assert.equal(f.state().world.map_id, map)
        assert.equal(f.state().world.point_id, 0)
        assert.equal(f.state().cultTrial, undefined)
        f.call('QuitPhotoGraphScene')
        assert.equal(f.state().world.map_id, history.at(-1).map_id)
        assert.equal(f.entry().growup.cur_starting_id, 201)
    } finally {
        f.store.close()
    }
})

test('no-point cultivation admission rejects stale-run and foreign-creator requests without moving the player', () => {
    const f = qualifiedGrowupFixture('growup-entry-guards')
    try {
        const map = f.state().world.map_id,
            before = structuredClone(f.state().world)
        assert.throws(
            () => f.call('EnterWorldMap', { map_id: map, point_id: 0, creator_id: f.session.id + 1 }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state().world, before)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growupRuntime.presentationEntry.run_guid = '0'
        })
        assert.throws(
            () => f.call('EnterWorldMap', { map_id: map, point_id: 0 }),
            (error) => error.code === ErrorCode.ActivityGrowUpInvalidStage,
        )
        assert.deepEqual(f.state().world, before)
    } finally {
        f.store.close()
    }
})

test('owned no-point trial returns preserve an abandoned run and allow an already-settled inactive run to leave', () => {
    const f = qualifiedGrowupFixture('growup-terminal-return')
    try {
        const map = f.state().world.map_id
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growup.cur_growup_trail_stage = 1
        })
        f.call('SelectCultTrial', { activity_id: 60002, trial_id: 111 })
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: 111 })
        f.call('EndDungeonScene', { result: 4 })
        f.call('EnterWorldMap', { map_id: map, point_id: 0 })
        assert.equal(f.entry().growup.cur_starting_id, 201)
        assert.equal(f.entry().growup.cur_stage, 1)
        f.call('EnterCultTrial', { activity_id: 60002, trial_id: 111 })
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted post-settlement boundary; financial bankruptcy itself
            // is exercised by the dedicated actual settlement tests.
            Object.assign(s.cultTrial, {
                switch_step_accepted: true,
                status: 3,
                battle_complete: true,
                score: 6000,
                end_time: 1800000000,
            })
            s.activities[60002].growup = f.game.activities.growup.fresh(60002)
            s.activities[60002].growupRuntime = {}
        })
        f.call('WorldPoint', { point_id: 0 })
        assert.equal(f.state().world.map_id, map)
        assert.equal(f.state().world.point_id, 0)
        assert.equal(f.entry().growup.cur_starting_id, 0)
        assert.equal(f.state().cultTrial, undefined)
    } finally {
        f.store.close()
    }
})
