import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWeeklyStoryFixture } from './weekly-story-current-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import { parseRewards } from '../src/rewards.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'

test('current weekly victory advances the three lifetime15004 achievements before any chest claim without borrowing periodic totals', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-weekly-clear-achievements-')),
        variables = {
            LURUKAPS_WEEKLY_STORY_TRACE_DIR: directory,
            LURUKAPS_REWARD_SOURCE_LOG: path.join(directory, 'reward-source.jsonl'),
        },
        previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]))
    Object.assign(process.env, variables)
    const f = createWeeklyStoryFixture('weekly-clear-achievements-current'),
        ids = [5050006, 5050007, 5050008],
        edit = (fn) => f.store.transact(f.session().id, 0, fn),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session().id),
        originalEncode = f.protocol.encode
    try {
        const model = achievementCatalogue(f.tables)
        assert(ids.every((id) => model.rules.get(id).supported))
        assert.deepEqual(
            ids.map((id) => model.byId.get(id).param),
            [5, 10, 100],
        )
        assert(
            !compileCurrentFinishCondition(f.tables, '15004#1#0#5', { scope: 'achievement', target: 5 }).supported,
            'unrecovered nonzero selectors cannot be treated as all weekly dungeons',
        )
        f.enter(101)
        assert.equal(f.state().weeklyDungeonRecords?.[101], undefined)
        f.positionForTrigger()
        f.trigger()
        f.call('PlayerStoryStop', { story_id: f.plan().story_id, op: 1 })
        assert.equal(f.run().materialStory.phase, 'done')
        edit((s) => {
            // Trusted existing victory records, not an inference from rewards,
            // best stars, weekly quota, or a daily/weekly mission counter.
            s.weeklyDungeonRecords = {
                101: {
                    weekly_id: 101,
                    dungeon_id: f.run().dungeon_id,
                    map_id: f.run().map_id,
                    star: 0,
                    success_count: 4,
                    success_time: '1799999900',
                    clearance_time: '1000',
                },
            }
            s.achievements.entries[5050008] = { value: 99, finishTime: 0, claimed: false }
        })
        f.call('WorldTimeSync', { world_time: 1500 })
        assert.deepEqual(
            ids.map((id) => f.state().achievements.entries[id].value),
            [4, 4, 4],
        )
        const noHistory = f.state()
        delete noHistory.weeklyDungeonRecords
        assert.equal(
            evaluateCurrentFinishCondition(model.rules.get(ids[0]).conditionProgram, {
                tables: f.tables,
                state: noHistory,
            }).value,
            0,
        )
        const partial = f.hurt(true)
        assert.equal(f.state().weeklyDungeonRecords[101].success_count, 4)
        assert(!partial.some((p) => p.id === 9900), 'ordinary hits do not scan or publish this achievement source')
        const currentBarDamage = () => {
            const enemy = f.boss().find((row) => row.hp > 0),
                definition = enemyDefinition(f.tables, f.state(), enemy.uuid),
                frame = f.damageFrame(),
                entry = f.protocol.byName.get('CSProtoBattleInfoReduce'),
                data = f.protocol.decode(entry.req, frame.payload)
            assert.equal(data.battle_info.length, 1, 'this current weekly fixture has one phased boss')
            // Native reports the current bar's actual loss; server HP is the
            // aggregate of every remaining bar, not the visible client value.
            data.battle_info[0].hurt_info.hp_change = -enemyHpView(definition, enemy.hp).hp
            frame.payload = f.protocol.encode(entry.req, data)
            return frame
        }
        const phases = enemyDefinition(f.tables, f.state(), f.boss()[0].uuid).hp_phases ?? []
        for (const _ of phases.slice(0, -1)) {
            const packets = f.dispatch(currentBarDamage())
            assert(!f.run().battle_complete)
            assert.equal(f.state().weeklyDungeonRecords[101].success_count, 4)
            assert(!packets.some((p) => p.id === 9900), 'an intermediate HP bar is not a weekly victory')
        }
        const frame = currentBarDamage(),
            before = f.state(),
            disk = sql(),
            sync = f.protocol.byName.get('CSProtoAchievementSync')
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === sync.rsp && value.achievements.some((row) => ids.includes(row.achievement_id))) {
                intercepted = true
                throw Error('weekly-clear-achievement-codec')
            }
            return originalEncode.call(this, type, value, ...args)
        }
        assert.throws(() => f.dispatch(frame), /weekly-clear-achievement-codec/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), disk)
        f.protocol.encode = originalEncode
        const packets = f.dispatch(frame),
            progress = f.packet(packets, 'CSProtoAchievementSync')
        assert.equal(f.run().battle_complete, true)
        assert.equal(f.state().weeklyDungeonRecords[101].success_count, 5)
        assert(!f.run().chest_claimed)
        assert.deepEqual(
            progress.achievements.map((row) => [row.achievement_id, row.count]),
            ids.map((id) => [id, [5]]),
        )
        assert(packets.findIndex((p) => p.id === 10706) < packets.findIndex((p) => p.id === sync.id))
        assert(!packets.some((p) => p.id === 10705), 'damage10705 retains its no-response contract')
        assert(f.state().achievements.entries[ids[0]].finishTime > 0)
        assert.equal(f.state().achievements.entries[ids[1]].finishTime, 0)
        const repeated = f.dispatch(frame)
        assert.equal(f.state().weeklyDungeonRecords[101].success_count, 5)
        assert(!repeated.some((p) => p.id === sync.id))
        const reward = f.reply('AchievementReward', f.call('AchievementReward', { u32: ids[0] }))
        assert.deepEqual(reward.rewards, parseRewards(model.byId.get(ids[0]).reward))
        assert(f.state().achievements.entries[ids[0]].claimed)
        assert.deepEqual(f.reply('AchievementReward', f.call('AchievementReward', { u32: ids[0] })).rewards, [])
        const chest = { box_id: f.chest().id, times: 1 }
        f.call('StaminaBoxGet', chest)
        f.call('StaminaBoxGet', chest)
        assert.equal(f.state().weeklyDungeonRecords[101].success_count, 5)
        f.login()
        assert.deepEqual(
            ids.map((id) => f.state().achievements.entries[id].value),
            [5, 5, 5],
        )
        assert(f.state().achievements.entries[ids[0]].claimed)
        assert.equal(JSON.parse(sql().state).weeklyDungeonRecords[101].success_count, 5)
    } finally {
        f.protocol.encode = originalEncode
        f.close()
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
