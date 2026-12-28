import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantGrowupStatus } from '../src/growup-status-charges.js'
import { growupAttributeReward } from '../src/growup-reward-modifiers.js'
import { ensureCultTrialScene } from '../src/cult-trial.js'
import { recordCultTrialHistory } from '../src/cult-trial-history.js'

test('current travel and examination rewards apply only their active source bonuses at settlement with caps and atomic claims', () => {
    const f = petModelFixture('growup-reward-modifiers-current'),
        activity = 60001,
        g = () => f.state().activities[activity].growup,
        attr = (id) => g().growup_train_attr.find((a) => a.attr_id === id).attr_value,
        max = f.tables.get('game_events_cul').find((r) => r.Id === activity).maxAttr,
        status = (id) =>
            f.tables.get('game_events_cul_status').find((r) => r.statusID === id && r.activityid === activity),
        sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        packet = f.game.packet,
        examinationChanges = (trial, star) => {
            const effect = f.tables
                .get('game_events_cul_effect')
                .find((e) => e.Id === Number(trial.effect1.split('|')[star - 1]))
            return effect.param.split('|').map((text) => {
                const [id, base, source] = text.split('#').map(Number)
                assert.equal(source, 3)
                return { attr_id: id, attr_value: Math.min(max - attr(id), Math.floor((base * 12) / 10)) }
            })
        },
        offer = (eventId) =>
            f.store.transact(f.session.id, 0, (s) => {
                const entry = s.activities[activity],
                    data = entry.growup
                data.event_datas = [
                    { event_id: eventId, cur_step: 0, finish: false, duration: 999, event_option_ids: [] },
                ]
                delete data.cur_event_data
                data.cur_cost_expedition_count = 2
            }),
        event = (eventId, entrance, option) => {
            const changes = []
            f.call('ActivityGrowUpEventSelectReq', { activity_id: activity, event_id: eventId, optional_id: entrance })
            for (let n = 0; g().cur_event_data && n < 16; n++) {
                const step = f.tables
                        .get('game_events_cul_eventstep')
                        .find((r) => r.systemId === eventId && r.step === g().cur_event_data.cur_step),
                    selected = String(step.option).split('|').map(Number).includes(option) ? option : 0
                const frames = f.call('ActivityGrowUpEventSelectReq', {
                    activity_id: activity,
                    event_id: eventId,
                    optional_id: selected,
                })
                const notification = frames.find((row) => row.id === 10417)
                if (notification) {
                    assert.deepEqual(
                        frames.map((p) => p.id).filter((id) => [10400, 10411, 10417].includes(id)),
                        [10400, 10411, 10417],
                    )
                    const delta = f.protocol.decode(f.protocol.byId.get(10417).rsp, notification.payload)
                    assert.equal(delta.change_type, 2)
                    changes.push(...delta.growup_attr_change)
                }
            }
            assert(!g().cur_event_data)
            return changes
        }
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: activity, starting_id: 101, select_assist_char_ids: [] })
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[activity],
                data = entry.growup
            data.assist_chars = []
            data.growup_status = []
            data.growup_mood.mood_level = 2
            data.growup_train_attr.forEach((a) => {
                a.attr_value = 1000
            })
            // Trusted existing permanent statuses; acquisition is not the
            // producer under test. The travel option below grants10035 itself.
            for (const id of [10006, 10001]) grantGrowupStatus(data, status(id), entry)
        })
        offer(2001)
        const first = attr(104)
        assert.equal(event(2001, 200100, 200101).find((row) => row.attr_id === 104).attr_value, 60)
        assert.equal(
            attr(104) - first,
            60,
            '50 travel reward gets existing20%, not the10% granted later in the effect list',
        )
        assert(g().growup_status.some((s) => s.status_id === 10035))
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[activity].growup.growup_train_attr.find((a) => a.attr_id === 104).attr_value = max - 5
        })
        offer(1001)
        const second = attr(101)
        event(1001, 100100, 100112)
        assert.equal(attr(101) - second, 26, 'travel20% and10% add, examination20% is excluded')
        assert.equal(attr(104), max)
        assert.equal(growupAttributeReward(f.tables, g(), activity, 2, 5), 6, 'floor fractional positive rewards')
        assert.equal(growupAttributeReward(f.tables, g(), activity, 2, -5), -5)
        assert.equal(growupAttributeReward(f.tables, g(), activity, 1, 5), 5)
        // Legitimate previous three-star history qualifies this sweep; no
        // previous battle is replayed or credited as a new victory.
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[activity],
                data = entry.growup
            Object.assign(data, { cur_stage: 1, cur_growup_trail_stage: 1, select_trail_id: 101, cur_growup_stage: 4 })
            data.growup_train_attr.forEach((a) => {
                a.attr_value = 1000
            })
            recordCultTrialHistory(
                entry,
                f.tables.get('game_events_cul_trial').find((r) => r.trialId === 101 && r.systemId === activity),
                { trail_id: 101, star: 3, score: '6000', guid: 'trusted-prior-win' },
            )
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
        })
        const sweepTrial = f.tables
                .get('game_events_cul_trial')
                .find((r) => r.trialId === 101 && r.systemId === activity),
            expectedSweep = examinationChanges(sweepTrial, 3),
            beforeSweep = structuredClone(g().growup_train_attr)
        f.call('SweepCultTrial', { activity_id: activity, trial_id: 101 })
        for (const change of expectedSweep)
            assert.equal(
                attr(change.attr_id),
                beforeSweep.find((a) => a.attr_id === change.attr_id).attr_value + change.attr_value,
            )
        const swept = structuredClone(g().growup_train_attr)
        f.call('SweepCultTrial', { activity_id: activity, trial_id: 101 })
        assert.deepEqual(g().growup_train_attr, swept)
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[activity],
                data = entry.growup
            Object.assign(data, { cur_stage: 2, cur_growup_trail_stage: 2, select_trail_id: 201, cur_growup_stage: 8 })
            data.growup_train_attr.forEach((a) => {
                a.attr_value = 1000
            })
            grantGrowupStatus(data, status(10008), entry)
        })
        f.call('EnterCultTrial', { activity_id: activity, trial_id: 201 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.store.transact(f.session.id, 0, (s) => {
            // End-of-battle checkpoint; the final configured wave still dies
            // through the real combat report and owns the victory result.
            s.cultTrial.current_wave = 3
            s.cultTrial.completed_waves = 2
            s.combat.entities = {}
            ensureCultTrialScene(f.tables, s, 1800000000)
        })
        const s = f.state(),
            enemies = Object.values(s.combat.entities).filter((e) => e.object_id === 7 && e.hp > 0)
        assert(enemies.length)
        f.call('BattleInfoReduce', {
            base_time: '1800000000000',
            uint64_dic: [s.cultTrial.pets[0].guid, ...enemies.map((e) => e.uuid)],
            battle_info: enemies.map((e, i) => ({
                hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -e.hp },
            })),
        })
        assert(f.state().cultTrial.battle_complete && f.state().cultTrial.star > 0)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[activity].growup.growup_status.find((r) => r.status_id === 10008).cur_duration_time = 0
        })
        const trial = f.tables.get('game_events_cul_trial').find((r) => r.trialId === 201 && r.systemId === activity),
            result = f.state().cultTrial,
            expected = examinationChanges(trial, result.star),
            before = f.state(),
            beforeSql = sql()
        assert(
            result.attr_changes.some((row, i) => row.attr_value > expected[i].attr_value),
            'preview includes the status that expires before the claim',
        )
        f.game.packet = function (id, value, ...rest) {
            const entry = f.protocol.byName.get('CSProtoCultTrialSwitchStep')
            if (id === entry.id || id === entry.name) throw Error('growup-bonus-claim-codec')
            return packet.call(this, id, value, ...rest)
        }
        assert.throws(
            () => f.call('CultTrialSwitchStep', { activity_id: activity, trial_id: 201 }),
            /growup-bonus-claim-codec/,
        )
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), beforeSql)
        f.game.packet = packet
        f.call('CultTrialSwitchStep', { activity_id: activity, trial_id: 201 })
        for (const change of expected)
            assert.equal(
                attr(change.attr_id),
                before.activities[activity].growup.growup_train_attr.find((a) => a.attr_id === change.attr_id)
                    .attr_value + change.attr_value,
            )
        const claimed = structuredClone(g().growup_train_attr)
        f.call('CultTrialSwitchStep', { activity_id: activity, trial_id: 201 })
        assert.deepEqual(g().growup_train_attr, claimed)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
