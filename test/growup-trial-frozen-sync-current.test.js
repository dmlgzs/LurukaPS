import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { ensureCultTrialScene } from '../src/cult-trial.js'
import { committedPlayer } from './helpers/committed-player.js'

test('10705 final cultivation hit detaches all activity notification state, rolls back encoding and persists one result', () => {
    const previous = process.env.LURUKAPS_TEST_LAYOUT
    process.env.LURUKAPS_TEST_LAYOUT = '5'
    let f
    try {
        f = qualifiedGrowupFixture('growup-trial-frozen-sync-current')
    } finally {
        if (previous === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = previous
    }
    try {
        const system = f.game.activities.growup,
            eventId = 1001,
            first = system.eventSteps(eventId).find((row) => row.isFirstStep === 1)
        assert(first)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted earlier activity checkpoint. Keep its offered event when
            // another activity finishes; do not replay its complete story.
            const old = s.activities[60001],
                g = old.growup
            g.event_datas = [{ event_id: eventId, finish: false, duration: 997, cur_step: first.step }]
            s.activities[60002].growup.cur_growup_trail_stage = 1
            for (const attr of s.activities[60002].growup.growup_train_attr) attr.attr_value = 100
        })
        const selection = { activity_id: 60002, trial_id: 111 }
        f.call('SelectCultTrial', selection)
        f.call('EnterCultTrial', selection)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        const waves = f.tables
                .get('game_events_cul_trial_wave')
                .filter((row) => row.trialId === selection.trial_id)
                .sort((a, b) => a.waveId - b.waveId),
            final = waves.at(-1),
            objects = String(final.worldMapId).split('|').map(Number)
        f.store.transact(f.session.id, 0, (s) => {
            // Only exercise the last-hit boundary at a trusted final wave.
            Object.assign(s.cultTrial, { current_wave: final.waveId, completed_waves: waves.at(-2).waveId })
            ensureCultTrialScene(f.tables, s, f.game.clock())
            for (const actor of Object.values(s.combat.entities).filter((row) => objects.includes(row.object_id))) {
                actor.hp = 40
                actor.alive_state = 0
            }
        })
        f.store.flushPending()
        const last = Object.values(f.state().combat.entities).filter((row) => objects.includes(row.object_id)),
            hit = (amount, index) => ({
                uint64_dic: [f.state().cultTrial.heroes[0].guid, ...last.map((row) => row.uuid)],
                battle_info: last.map((row, i) => ({
                    hurt_info: {
                        from_id: '1',
                        tar_id: String(i + 2),
                        hp_change: -amount,
                        dmg_inc_id: index + i,
                    },
                })),
                base_time: String(1800000000000 + index),
            }),
            id = f.protocol.byName.get('CSProtoBattleInfoReduce').id,
            handler = f.game.handlers.get(id),
            originalNotify = f.game.activities.notify
        let published,
            publications = 0
        f.game.handlers.set(id, (c, r) => {
            published = c.state.activities
            assert(Object.isFrozen(published[60001].growup.event_datas[0]), 'reproduce v5 borrowed sibling events')
            return handler(c, r)
        })
        f.game.activities.notify = function (...args) {
            publications++
            return originalNotify.apply(this, args)
        }
        const prior = structuredClone(f.state().activities[60001])
        f.call('BattleInfoReduce', hit(1, 1))
        assert.equal(publications, 0, 'ordinary damage does not copy/publish activity state')
        assert.equal(f.state().cultTrial.result_published, undefined)
        const damage = hit(39, 100),
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byName.get('CSProtoActivitySync').rsp) throw Error('cult-frozen-sync-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', damage), /cult-frozen-sync-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'HP, result and all activity normalizations roll back together')
        const packets = f.call('BattleInfoReduce', damage),
            state = f.state(),
            sync = packets.find((packet) => packet.id === f.protocol.byName.get('CSProtoActivitySync').id)
        assert(sync)
        assert.equal(packets.filter((p) => p.id === 10729).length, last.length)
        assert.deepEqual(state.pets, before.pets, 'trial kill rewards do not credit the permanent roster')
        assert.equal(state.cultTrial.battle_complete, true)
        assert.equal(state.cultTrial.result_published, true)
        assert.equal(state.cultTrial.status, 3)
        assert(last.every((row) => state.combat.entities[row.uuid].hp === 0))
        assert.deepEqual(state.activities[60001], prior, 'another activity keeps its prior progress')
        assert.deepEqual(published[60001], prior, 'the shared snapshot is never mutated')
        const result = structuredClone(state.activities[60002].growup.trails)
        assert.equal(result[0].trail_id, 111)
        assert.equal(result[0].guid, state.activities[60002].growup.guid)
        const count = publications
        assert.equal(
            f.call('BattleInfoReduce', damage).some((p) => p.id === 10729),
            false,
        )
        assert.equal(publications, count, 'duplicate final hit does not publish or register another result')
        assert.deepEqual(f.state().activities[60002].growup.trails, result)
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(saved.cultTrial.result_published, true)
        assert.deepEqual(saved.activities[60001], prior)
        assert.deepEqual(saved.activities[60002].growup.trails, result)
    } finally {
        f.store.close()
    }
})
