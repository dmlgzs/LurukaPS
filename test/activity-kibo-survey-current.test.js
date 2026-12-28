import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loginDayFixture, loginTables } from './login-day-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { createPets } from '../src/pets.js'
import {
    kiboSurveyCalendar,
    kiboSurveyTaskRule,
    kiboSurveyTaskValue,
    kiboSurveyScoreValue,
    kiboSurveySnapshot,
} from '../src/activity-kibo-survey.js'
import { queryDraft } from '../src/query-draft.js'
import { battlePassTaskModel } from '../src/battle-pass-tasks.js'
import { ErrorCode } from '../src/error-codes.js'

test('survey calendar follows the advertised +8 reset day without inventing a per-account opening date', () => {
    const start = Date.UTC(2026, 11, 4, 19, 59, 50) / 1000
    assert.equal(kiboSurveyCalendar(start, start, 4, 7).day, 1)
    assert.equal(kiboSurveyCalendar(start, start + 10, 4, 7).day, 2)
    assert.equal(kiboSurveyCalendar(start, start - 10, 4, 7).day, 1)
    assert.equal(kiboSurveyCalendar(start, start + 9 * 86400, 4, 7).day, 7)
    assert.equal(kiboSurveyCalendar(start, start, 4, 7).refresh, start + 10)
})

test('survey observes current transaction acquisitions and replacement without altering the published handbook', () => {
    const activity = loginTables.get('game_events').find((row) => row.type === 130),
        day = loginTables.get('game_events_kibo_survey').find((row) => row.groupId === activity.systemId),
        [petId, , weight] = day.kiboMission.split('|')[0].split('#').map(Number),
        handbook = Object.freeze({
            [petId]: Object.freeze({ pet_id: petId, obtain_count: 0 }),
        }),
        base = { petHandbook: handbook },
        draft = queryDraft(base, false, true),
        score = () =>
            kiboSurveySnapshot(loginTables, draft.state, activity.id, 1800000000).data.find(
                (row) => row.survey_id === day.id,
            ).score
    assert.equal(score(), 0)
    draft.state.petHandbook[petId].obtain_count = 1
    assert.equal(score(), weight, 'readers see this transaction rather than a retained old snapshot')
    draft.state.petHandbook = {}
    assert.equal(score(), 0, 'a replaced branch is visible immediately')
    assert.equal(base.petHandbook, handbook)
    assert.equal(base.petHandbook[petId].obtain_count, 0, 'published source remains unchanged')
})

test('current survey uses trusted acquisitions before unlock, publishes score immediately, pays10405 once and retains state on rollback and cold login', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kibo-survey-current-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'kibo-survey-current'
    let f = loginDayFixture(name, file)
    const now = 1800000000,
        activityId = 7001,
        state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        activity = (frames) =>
            frames
                .filter((p) => p.id === f.protocol.byName.get('CSProtoActivitySync').id)
                .flatMap((p) => decode(p).activitys)
                .findLast((r) => r.id === activityId),
        score = (row) => row.data.kibo_survey.data.find((r) => r.survey_id === 101).score,
        gm = (id) => f.call('GMCommand', { command: Buffer.from(`give 5 ${id} 1`).toString('base64') }),
        claim = (id) => f.call('ActivityReward', { activity_id: activityId, reward_id_list: [id] }),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.id)
    try {
        f.enter()
        const day = f.tables.find('game_events_kibo_survey', 101),
            missions = day.kiboMission.split('|').map((t) => t.split('#').map(Number)),
            rewardIds = day.rewardid.split('|').map(Number),
            [first, second, third] = missions.map((t) => t[0])
        // Runtime GM acquisitions precede the real activity gate. Existing box
        // contents are a separate trusted checkpoint, not a fabricated obtain.
        gm(first)
        gm(second)
        f.store.transact(f.id, 0, (s) => {
            createPets(f.tables, s, third, 1)
            qualifyCurrentCombatWorld(f.tables, s)
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            f.game.systemUnlocks.prepare(s)
        })
        // Current10400 is a server push; initialization comes from entry,
        // not the retired ActivityGet name still present in old fixtures.
        const before = activity(f.enter('EnterGame', { reconnect: true }))
        assert(before && before.data.kibo_survey)
        assert.equal(before.data.kibo_survey.data.length, 7)
        assert.equal(score(before), 4, 'two genuine gains count before opening; old owned pet does not')
        assert.equal(
            f.game.activities.window(f.tables.find('game_events', activityId), now).start_time,
            0,
            'current offline policy advertises start_time0, so the client calendar has all days open',
        )
        const legacy = structuredClone(state())
        delete legacy.petHandbook[first].obtain_count
        assert(legacy.petHandbook[first].report_reward_times > 0)
        assert.equal(
            kiboSurveyScoreValue(f.tables, legacy, [81011, activityId, 101, 6], activityId, now),
            4,
            'trusted previously paid reports are a lower bound; no old inventory scan is needed',
        )
        assert.equal(legacy.petHandbook[first].obtain_count, undefined, 'projection does not rewrite old history')
        assert.equal(before.rewards.find((r) => r.id === rewardIds[0]).state, 0)
        assert.throws(() => claim(rewardIds[0]), { code: ErrorCode.ActivityRewardStateError })
        const originalPacket = f.game.packet,
            initial = state(),
            disk = sql()
        let intercepted = false
        f.game.packet = function (name, value, ...args) {
            if (name === 'CSProtoActivitySync' && value.activitys?.some((r) => r.id === activityId && score(r) >= 6)) {
                intercepted = true
                throw Error('survey-progress-codec')
            }
            return originalPacket.call(this, name, value, ...args)
        }
        try {
            assert.throws(() => gm(third), /survey-progress-codec/)
            assert(intercepted)
            assert.deepEqual(state(), initial)
            assert.deepEqual(sql(), disk)
        } finally {
            f.game.packet = originalPacket
        }
        const gained = gm(third),
            ready = activity(gained)
        assert.equal(score(ready), 7)
        assert.equal(ready.rewards.find((r) => r.id === rewardIds[0]).state, 1)
        assert.equal(ready.rewards.find((r) => r.id === rewardIds[1]).state, 0)
        assert(
            gained.findIndex((p) => p.id === f.protocol.byName.get('CSProtoActivitySync').id) <
                gained.findIndex((p) => p.id === f.protocol.byName.get('CSProtoGMCommand').id),
        )
        assert.equal(
            kiboSurveyTaskValue(f.tables, state(), activityId, now),
            3,
            '81012 counts completed missions, not score',
        )
        assert.equal(kiboSurveyTaskRule(f.tables, [81012, activityId, 25]), true)
        const surveyTask = battlePassTaskModel(f.tables).rows.find((r) => r.id === 1001310)
        assert.equal(surveyTask.supported, true, 'current time-condition support keeps the real survey task')
        assert.deepEqual(surveyTask.showRules, [[16075, 100014]], 'time gate is preserved, not aliased to a system')
        const capped = gm(third)
        assert.equal(
            activity(capped),
            undefined,
            'unchanged capped progress does not produce a redundant activity push',
        )
        assert.equal(
            kiboSurveyScoreValue(f.tables, state(), [81011, activityId, 101, 6], activityId, now),
            7,
            'extra same-species gains cannot exceed a mission cap',
        )
        const originalEncode = f.protocol.encode,
            beforeClaim = state(),
            saved = sql(),
            responseType = f.protocol.byName.get('CSProtoActivityReward').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === responseType) throw Error('survey-reward-codec')
            return originalEncode.call(this, type, ...args)
        }
        try {
            assert.throws(() => claim(rewardIds[0]), /survey-reward-codec/)
            assert.deepEqual(state(), beforeClaim)
            assert.deepEqual(sql(), saved)
        } finally {
            f.protocol.encode = originalEncode
        }
        const paid = claim(rewardIds[0]),
            ack = decode(paid.find((p) => p.id === f.protocol.byName.get('CSProtoActivityReward').id))
        assert(
            ack.rewards.some((r) => r.itemtype === 14),
            'real configured egg drop is granted',
        )
        assert.equal(activity(paid).rewards.find((r) => r.id === rewardIds[0]).state, 2)
        const bag = structuredClone(state().player.sbag_infos)
        assert.deepEqual(
            decode(claim(rewardIds[0]).find((p) => p.id === f.protocol.byName.get('CSProtoActivityReward').id)).rewards,
            [],
        )
        assert.deepEqual(state().player.sbag_infos, bag)
        const beforeCold = structuredClone(state().petHandbook)
        f.store.close()
        f = loginDayFixture(name, file)
        const restored = activity(f.enter())
        assert.equal(score(restored), 7)
        assert.equal(restored.rewards.find((r) => r.id === rewardIds[0]).state, 2)
        assert.deepEqual(state().petHandbook, beforeCold)
        assert.deepEqual(state().player.sbag_infos, bag)
    } finally {
        f.store.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
