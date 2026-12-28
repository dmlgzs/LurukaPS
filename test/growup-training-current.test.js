import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'

test('current cultivation exhausted stamina bypasses failure reduction while positive stamina still receives it', () => {
    const f = achievementFixture('current-training-exhaustion'),
        tables = f.tables,
        g = () => f.state().activities[60001].growup,
        decode = (packets) => {
            const entry = f.protocol.byName.get('CSProtoActivityGrowUpTrainReq')
            return f.protocol.decode(entry.rsp, packets.find((packet) => packet.id === entry.id).payload)
        }
    try {
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted entry qualification, not a replay of the activity guide.
            state.tasks = []
            state.player.basic_info.lv = 20
            state.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(state)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        const status = tables.get('game_events_cul_status').find((row) => row.statusID === 10004),
            effect = tables.get('game_events_cul_effect').find((row) => row.Id === 10004)
        assert.equal(status.activityid, 60001)
        assert.equal(status.effect, '10004')
        assert.equal(effect.type, 23)
        assert.equal(effect.param, '9200')
        f.store.transact(f.session.id, 0, (state) => {
            const g = state.activities[60001].growup
            g.assist_chars = []
            for (const option of g.train_options) option.assist_char_ids = []
            g.growup_status = [{ status_id: status.statusID, cur_duration_time: status.duration }]
            g.growup_stamina.stamina = 40
        })
        // Current IL: remaining 20 gives base 3360, modified to 3091.
        // A draw of 3200 succeeds only when the valid reduction is applied.
        f.game.rng = (maximum) => (maximum === 10000 ? 3200 : 0)
        const request = { activity_id: 60001, train_option_id: 1 }
        const first = f.call('ActivityGrowUpTrainReq', request)
        assert.equal(decode(first).train_prob_result, 2)
        assert.equal(g().growup_stamina.stamina, 20)
        // The second training consumes the last 20 stamina. GetFailureResult
        // returns 10000 before TrainValue.ComputeResult can apply the status.
        f.game.rng = (maximum) => (maximum === 10000 ? 9500 : 0)
        const second = f.call('ActivityGrowUpTrainReq', request)
        assert.equal(decode(second).train_prob_result, 1)
        assert.equal(g().growup_stamina.stamina, 0)
        assert.equal(g().action_count, 2)
    } finally {
        f.store.close()
    }
})
