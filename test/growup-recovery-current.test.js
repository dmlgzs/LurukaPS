import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'

test('current assistant bond unlock produces the approved recovery boost for actual rest and the shared positive-effect path', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growup-recovery-current-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'growup-recovery-current',
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-source.jsonl')
    let f = achievementFixture(name, file)
    const state = () => f.state(),
        g = () => state().activities[60001].growup,
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
            const runtime = f.game.activities.growup.ensure(f.game.activities.entry(s, 60001), 60001)
            // Prior ending checkpoint qualifies the real102 starting scenario;
            // it does not replay the previous whole cultivation cycle.
            runtime.end_data.complete_end = [
                { id: 101, top_rating: '0', attrs: [], chrs: [], trails: [], starting_ids: [101] },
            ]
        })
        f.game.rng = () => 0
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 102, select_assist_char_ids: [] })
        assert(g().assist_chars.some((row) => row.assist_char_id === 102))
        assert(!g().growup_status.some((row) => row.status_id === 10003))
        assert(
            g()
                .train_options.find((row) => row.train_option_id === 1)
                .assist_char_ids.includes(102),
        )
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted near-level-up bond checkpoint; the real training crosses
            //60 and executes current level3 lvlupeffect11003.
            s.activities[60001].growup.assist_chars.find((row) => row.assist_char_id === 102).bond = 59
        })
        f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 1 })
        const status = f.tables.get('game_events_cul_status').find((row) => row.statusID === 10003),
            effect = f.tables.get('game_events_cul_effect').find((row) => row.Id === Number(status.effect)),
            rest = f.tables.get('game_events_cul_rest').find((row) => row.systemId === 60001 && row.rest === 1)
        assert.equal(effect.type, 27)
        assert.equal(effect.param, '1500')
        assert.equal(rest.addStamina, 60)
        assert(g().growup_status.some((row) => row.status_id === status.statusID))
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.growup_stamina.stamina = 0
        })
        const before = structuredClone(state()),
            saved = disk(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(10400).rsp) throw Error('growup-recovery-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('ActivityGrowUpRestReq', { activity_id: 60001 }), /growup-recovery-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const packets = f.call('ActivityGrowUpRestReq', { activity_id: 60001 }),
            ack = packets.findIndex((row) => row.id === f.protocol.byName.get('CSProtoActivityGrowUpRestReq').id)
        assert.equal(g().growup_stamina.stamina, 69, 'the actual60 recovery gains the table15% modifier')
        assert(packets.findIndex((row) => row.id === 10400) >= 0)
        assert(packets.findIndex((row) => row.id === 10400) < ack)

        // Component-only probes on copies of this real produced status. These
        // do not claim to play another full event or unlock the second trait.
        const system = f.game.activities.growup,
            copy = structuredClone(g()),
            positive = f.tables.get('game_events_cul_effect').find((row) => row.type === 1 && row.param === '10'),
            negative = f.tables.get('game_events_cul_effect').find((row) => row.type === 2 && row.param === '10')
        copy.growup_stamina.stamina = 0
        system.effects(copy, 60001, String(positive.Id))
        assert.equal(copy.growup_stamina.stamina, 11, 'positive event recovery rounds down')
        copy.growup_stamina.stamina = 50
        system.effects(copy, 60001, String(negative.Id))
        assert.equal(copy.growup_stamina.stamina, 40, 'negative consumption is unchanged')
        copy.growup_stamina.stamina = 99
        system.effects(copy, 60001, String(positive.Id))
        assert.equal(copy.growup_stamina.stamina, 100)
        copy.growup_status.push({ status_id: 10016, cur_duration_time: 999, cur_enable_time: copy.cur_growup_stage })
        copy.growup_stamina.stamina = 0
        system.effects(copy, 60001, String(positive.Id))
        assert.equal(copy.growup_stamina.stamina, 12, 'different15% and5% traits sum to20%')
        copy.growup_status.find((row) => row.status_id === 10016).cur_duration_time = 0
        copy.growup_stamina.stamina = 0
        system.effects(copy, 60001, String(positive.Id))
        assert.equal(copy.growup_stamina.stamina, 11, 'expired status no longer contributes')
        const terminal = structuredClone(g())
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(g(), terminal)
    } finally {
        f.store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
