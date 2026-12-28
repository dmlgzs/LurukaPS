import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'

test('current assistant level-up grants the exam status without adding its20% to ordinary training', () => {
    const f = petModelFixture('growup-trial-status-scope-current'),
        activity = 60001,
        g = () => f.state().activities[activity].growup,
        value = (id) => g().growup_train_attr.find((row) => row.attr_id === id).attr_value
    try {
        const status = f.tables.get('game_events_cul_status').find((row) => row.statusID === 10001),
            effect = f.tables.get('game_events_cul_effect').find((row) => row.Id === 10001),
            assistantLevel = f.tables
                .get('game_events_cul_assistlevel')
                .find((row) => row.assisId === 100 && row.bondLevel === 1)
        assert.equal(status.effect, '10001')
        assert.equal(effect.type, 28)
        assert.equal(effect.param, '2000')
        assert.equal(assistantLevel.lvlupeffect, '11001')
        assert.equal(assistantLevel.assistTrainModifier, 1500)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted activity qualification; do not replay the guide chain.
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: activity, starting_id: 101, select_assist_char_ids: [] })
        f.store.transact(f.session.id, 0, (s) => {
            // A genuine owned assistant at the point before its first rank-up.
            // The exam status itself is granted by the real training callback.
            const data = s.activities[activity].growup
            data.assist_chars.find((row) => row.assist_char_id === 100).bond = 24
            data.growup_status = []
            data.growup_mood.mood_level = 2
        })
        f.game.rng = (maximum) => maximum - 1
        f.call('ActivityGrowUpTrainReq', { activity_id: activity, train_option_id: 1 })
        assert.equal(g().assist_chars.find((row) => row.assist_char_id === 100).bond, 32)
        assert(
            g().growup_status.some((row) => row.status_id === 10001),
            'do not fake or delete the exam state',
        )
        const assigned = g().train_options.find((row) => row.assist_char_ids.includes(100))
        assert.equal(assigned.train_option_id, 4)
        assert.equal(g().assist_chars.find((row) => row.assist_char_id === 100).is_bond_train, false)
        const training = f.tables
            .get('game_events_cul_train')
            .find((row) => row.systemId === activity && row.trainOption === 4 && row.trainLevel === 1)
        assert(String(training.addTrainAttr).split('|').includes('104#15'))
        const before = value(104)
        f.call('ActivityGrowUpTrainReq', { activity_id: activity, train_option_id: assigned.train_option_id })
        assert.equal(
            value(104) - before,
            17,
            'base15 with legitimate15% assistant bonus truncates to17, without exam20%',
        )
        assert(
            g().growup_status.some((row) => row.status_id === 10001),
            'scope correction preserves the exam status',
        )
    } finally {
        f.store.close()
    }
})
