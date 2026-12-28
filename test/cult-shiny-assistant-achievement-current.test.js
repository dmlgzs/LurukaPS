import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { cultAchievementValue } from '../src/cult-achievement-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('current80005 achievement follows the actual common-trigger assistant join, not permanent or historical partners, and survives reset', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cult-shiny-current-')),
        file = path.join(dir, 'private.sqlite'),
        account = 'cult-shiny-current',
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-source.jsonl')
    let f = achievementFixture(account, file)
    const state = () => f.state(),
        g = () => state().activities[60001].growup,
        entry = () => state().achievements.entries[4040006],
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted guide/level checkpoint, not a whole-story replay.
            s.tasks = []
            s.player.basic_info.lv = 20
            s.taskRecords = [106010, 102025, 404002].map((task_id) => ({ task_id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        f.call('ActivityGrowUpStartSelectReq', { activity_id: 60001, starting_id: 101, select_assist_char_ids: [] })
        assert.throws(() => f.call('AchievementReward', { u32: 4040006 }), { code: ErrorCode.AchievementIsRunning })
        const row = f.tables.find('achievement', 4040006),
            rule = achievementCatalogue(f.tables).rules.get(row.id).cultivation,
            effect = f.tables.get('game_events_cul_commoneffect').find((r) => r.triggereffect === '12581'),
            trigger = f.tables
                .get('game_events_cul_commontrigger')
                .find((r) => String(r.triggertimingid) === effect.triggertimingid)
        assert.equal(row.param, 1)
        assert.equal(rule.leaves.length, 13)
        assert.equal(trigger.triggertiming, '1|4|2|0')
        assert.equal(trigger.triggerchance, 300)
        assert(!g().assist_chars.some((r) => r.assist_char_id === 131))
        const pastOnly = structuredClone(state())
        pastOnly.activities[60001].growup.assist_chars = []
        pastOnly.activities[60001].growup.end_data.complete_end = [{ id: 1, chrs: [{ assist_char_id: 131 }] }]
        // Reader-only source-separation probe, never stored or used as a real unlock.
        pastOnly.activities[60001].growupPermanent = { unlocked: [131] }
        assert.equal(cultAchievementValue(pastOnly, rule), 0)
        f.store.transact(f.session.id, 0, (s) => {
            const current = s.activities[60001].growup
            current.growup_stamina.stamina = f.tables.get('game_events_cul').find((r) => r.Id === 60001).maxStamina
            for (const assistant of current.assist_chars) assistant.is_bond_train = false
        })
        // Valid full-stamina training has zero failure rate. A zero trigger
        // draw takes the table's 300/10000 branch; no join result is injected.
        f.game.rng = () => 0
        const before = structuredClone(state()),
            saved = disk(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(9900).rsp) throw Error('shiny-assistant-achievement-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(
                () => f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 4 }),
                /shiny-assistant-achievement-codec/,
            )
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const trained = f.call('ActivityGrowUpTrainReq', { activity_id: 60001, train_option_id: 4 }),
            ack = trained.findIndex((p) => p.id === f.protocol.byName.get('CSProtoActivityGrowUpTrainReq').id),
            sync = trained.findIndex((p) => p.id === 9900)
        assert(g().assist_chars.some((r) => r.assist_char_id === 131))
        assert.equal(entry().value, 1)
        assert(entry().finishTime > 0)
        assert(sync >= 0 && sync < ack)
        f.call('AchievementReward', { u32: row.id })
        const terminal = structuredClone(entry())
        assert(terminal.claimed)
        assert.deepEqual(f.reply(f.call('AchievementReward', { u32: row.id }), 9902).rewards, [])
        f.call('ActivityGrowUpResetReq', { activity_id: 60001 })
        assert(!g().assist_chars.some((r) => r.assist_char_id === 131))
        assert.deepEqual(entry(), terminal)
        f.store.close()
        f = achievementFixture(account, file)
        assert.deepEqual(entry(), terminal)
    } finally {
        f.store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
