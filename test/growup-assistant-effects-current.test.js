import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { changeGrowupAssistantBond } from '../src/growup-assistant-bond.js'
import { applyPermanentJoin } from '../src/growup-initial-perks.js'
import { assistantLevel } from '../src/growup-cycle.js'
import { growupActiveEffects, growupStatus } from '../src/growup-definition-index.js'
import { growupDayStartPresentation } from '../src/growup-status-presentation.js'

test('cultivation status and bond reads reuse static rows while current charges and bond stay live', () => {
    const f = permanentFixture('growup-lookup')
    try {
        const reads = new Map()
        const tables = {
            get(name) {
                reads.set(name, (reads.get(name) ?? 0) + 1)
                return f.tables.get(name)
            },
        }
        const assistant = { assist_char_id: 101, bond: 24 }
        assert.equal(assistantLevel({ tables }, assistant).bondLevel, 0)
        assistant.bond++
        assert.equal(assistantLevel({ tables }, assistant).bondLevel, 1)
        const row = growupStatus(tables, 20045, 60002)
        assert(row)
        assert.equal(growupStatus(tables, 20045, 60001), undefined)
        const status = { status_id: row.statusID, cur_duration_time: 1, cur_enable_time: 0 }
        const g = { growup_status: [status] }
        assert(growupActiveEffects(tables, g, 60002).length > 0)
        growupDayStartPresentation(tables, { statuses: [status] })
        status.cur_duration_time = 0
        status.cur_enable_time = row.charge
        assert.deepEqual(growupActiveEffects(tables, g, 60002), [])
        for (const kind of ['status', 'assistlevel', 'effect']) assert.equal(reads.get('game_events_cul_' + kind), 1)
    } finally {
        f.store.close()
    }
})

test('assistant bond gains share milestone effects and recover missing whole-run traits without refreshing existing ones', () => {
    const f = permanentFixture('growup-assistant-effects')
    try {
        f.unlock()
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60001],
                g = f.system.ensure(entry, 60001)
            g.assist_chars.push({ assist_char_id: 101, bond: 24, is_bond_train: false })
            // Actual event-effect12153 grants15 points to assistant101.
            f.system.effects(g, 60001, '12153')
            assert.equal(g.assist_chars.find((a) => a.assist_char_id === 101).bond, 39)
            assert(g.growup_status.some((r) => r.status_id === 10001))
            const assistant = g.assist_chars.find((a) => a.assist_char_id === 101)
            // Exercise a multi-level initial budget through its production
            // receipt writer, with current table milestones25/55/90.
            assistant.bond = 0
            g.growup_status = []
            const seal = entry.growupRuntime.initialPerks
            seal.bonds[101] = 100
            seal.applied_assistants = seal.applied_assistants.filter((id) => id !== 101)
            applyPermanentJoin(f.system, entry, g, 60001, assistant)
            assert.equal(assistant.bond, 100)
            assert.deepEqual(
                g.growup_status.map((r) => r.status_id),
                [10001, 10002],
            )
            applyPermanentJoin(f.system, entry, g, 60001, assistant)
            assert.equal(assistant.bond, 100, 'the initial budget is not spent twice')
            g.growup_status.find((r) => r.status_id === 10001).cur_duration_time = 900
            g.growup_status = g.growup_status.filter((r) => r.status_id !== 10002)
            delete entry.growupRuntime.assistantEffectsReconciled
            f.system.ensure(entry, 60001)
            assert.equal(g.growup_status.find((r) => r.status_id === 10001).cur_duration_time, 900)
            assert(g.growup_status.some((r) => r.status_id === 10002))
            const statuses = structuredClone(g.growup_status)
            changeGrowupAssistantBond(f.system, g, 60001, assistant, 0)
            f.system.ensure(entry, 60001)
            assert.deepEqual(g.growup_status, statuses)
        })
        // Existing real10413 training still applies its assigned assistant's
        // current table bonus; whole-run exam traits must not leak into it.
        f.game.rng = (max) => max - 1
        const g = f.g(),
            assigned = g.train_options.find((r) => r.assist_char_ids.includes(100))
        assert(assigned)
        f.store.transact(f.session.id, 0, (s) => {
            const data = s.activities[60001].growup
            data.growup_mood.mood_level = 2
            data.assist_chars.find((a) => a.assist_char_id === 100).is_bond_train = false
        })
        assert.equal(assigned.train_option_id, 1)
        const before = f.g().growup_train_attr.find((a) => a.attr_id === 101).attr_value
        const frames = f.call('ActivityGrowUpTrainReq', {
            activity_id: 60001,
            train_option_id: assigned.train_option_id,
        })
        assert(frames.some((p) => p.id === f.protocol.byName.get('CSProtoActivityGrowUpTrainReq').id))
        assert.equal(
            f.g().growup_train_attr.find((a) => a.attr_id === 101).attr_value - before,
            17,
            'base15 plus assistant1, with10% assistance, yields17; exam traits do not multiply training',
        )
    } finally {
        f.store.close()
    }
})
