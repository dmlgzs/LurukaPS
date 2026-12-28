import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { cultAchievementValue } from '../src/cult-achievement-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('current80011 completes on the real fifteenth distinct run join, not permanent or ending history, with atomic sync and terminal retention', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cult-assistant-count-')),
        file = path.join(dir, 'private.sqlite'),
        name = 'cult-assistant-count',
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-source.jsonl')
    let f = achievementFixture(name, file)
    const state = () => f.state(),
        g = () => state().activities[60001].growup,
        entry = () => state().achievements.entries[4040005],
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        const row = f.tables.find('achievement', 4040005),
            rule = achievementCatalogue(f.tables).rules.get(row.id).cultivation,
            assistants = f.tables.get('game_events_cul_assist').filter((r) => r.systemId === 60001),
            effect = f.tables.get('game_events_cul_effect').find((r) => r.Id === 12581)
        assert.equal(row.finishCondition, '80011#60001#15')
        assert(rule, 'the current assistant-count condition must be compiled')
        assert.equal(row.param, 15)
        assert.equal(effect.type, 13)
        assert.match(String(effect.param), /^131#/)
        const retained = assistants.filter((r) => r.assistId !== 131).slice(0, row.param - 1)
        assert.equal(retained.length, 14)
        const current = retained.map((r) => ({ assist_char_id: r.assistId, bond: 0, is_bond_train: false }))
        const past = structuredClone(state())
        past.activities[60001].growup.assist_chars = current.slice(0, 2)
        past.activities[60001].growup.end_data.complete_end = [{ id: 1, chrs: current }]
        past.activities[60001].growupPermanent = { unlocked: assistants.map((r) => r.assistId) }
        assert.equal(cultAchievementValue(past, rule), 2)
        past.activities[60001].growup.cur_starting_id = 0
        assert.equal(cultAchievementValue(past, rule), 0)
        past.activities[60001].growup.cur_starting_id = 101
        past.activities[60001].growup.assist_chars = [current[0], current[0]]
        assert.throws(() => cultAchievementValue(past, rule), { code: ErrorCode.GameConfig })
        past.activities[60001].growup.assist_chars = [...current, { assist_char_id: 0xffffffff }]
        assert.equal(cultAchievementValue(past, rule), 14, 'unknown historical IDs cannot replace current definitions')

        // Trusted current-run checkpoint immediately before the last join;
        // do not replay14 earlier branches or inject a completed achievement.
        f.store.transact(f.session.id, 0, (s) => {
            const runtime = s.activities[60001].growup
            runtime.assist_chars = current
            runtime.growup_stamina.stamina = f.tables.get('game_events_cul').find((r) => r.Id === 60001).maxStamina
        })
        f.call('ActivityGrowUpEnterReq', { activity_id: 60001 })
        assert.throws(() => f.call('AchievementReward', { u32: row.id }), { code: ErrorCode.AchievementIsRunning })
        assert.equal(entry().value, 14)
        // This is the existing real training4 -> common1007 -> effect12581
        // producer. A legal zero draw chooses its300/10000 chance branch.
        f.game.rng = () => 0
        const before = structuredClone(state()),
            saved = disk(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(9900).rsp) throw Error('assistant-count-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(
                () => f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 4 }),
                /assistant-count-codec/,
            )
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const packets = f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 4 })
        assert.equal(g().assist_chars.length, 15)
        assert(g().assist_chars.some((r) => r.assist_char_id === 131))
        assert.equal(entry().value, 15)
        assert(entry().finishTime > 0)
        assert(packets.findIndex((p) => p.id === 9900) >= 0)
        assert(
            packets.findIndex((p) => p.id === 9900) <
                packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoActivityGrowUpTrainReq').id),
        )
        f.call('AchievementReward', { u32: row.id })
        const terminal = structuredClone(entry())
        assert(terminal.claimed)
        assert.deepEqual(f.reply(f.call('AchievementReward', { u32: row.id }), 9902).rewards, [])
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        assert(g().assist_chars.length < 15)
        assert.deepEqual(entry(), terminal)
        f.store.close()
        f = achievementFixture(name, file)
        assert.deepEqual(entry(), terminal)
    } finally {
        f.store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
