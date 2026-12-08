import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWeeklyStoryFixture } from './weekly-story-current-fixture.js'

test('official24935 weekly102 route35751 admits current intro, accepted kill and one chest claim', () => {
    const artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-official-24935-')),
        keys = ['LURUKAPS_WEEKLY_STORY_TRACE_DIR', 'LURUKAPS_REWARD_SOURCE_LOG'],
        prior = keys.map((key) => process.env[key])
    process.env[keys[0]] = path.join(artifact, 'trace')
    process.env[keys[1]] = path.join(artifact, 'reward-source.jsonl')
    let f
    try {
        f = createWeeklyStoryFixture('official24935-weekly102-current')
        f.store.transact(f.session().id, 0, (s) => {
            // Qualify only the real prior-difficulty unlock; do not replay101
            // or invent any victory/claim for the102 route under acceptance.
            const previous = f.tables.find('dungeon_weekly', 101),
                box = f.tables.get('stamina_chest_drop').find((b) => b.worldFilter === `4|${previous.dungeonId}`)
            s.weeklyDungeonRecords = {
                101: {
                    weekly_id: 101,
                    dungeon_id: previous.dungeonId,
                    map_id: box.worldmapcityid,
                    star: 1,
                    success_count: 1,
                    success_time: '1790000000',
                    clearance_time: '1000',
                },
            }
        })
        const opening = f.enter(102)
        assert.equal(f.run().dungeon_id, 35751)
        assert.equal(f.run().kind, 'weekly')
        assert(
            opening.some((p) => p.id === 9513),
            'one-way9510 publishes current dungeon information via9513',
        )
        f.positionForTrigger()
        const packets = f.trigger()
        f.assertBossPublishedBeforeStory(packets)
        assert.equal(f.run().materialStory.phase, 'playing')
        f.call('PlayerStoryStop', { story_id: f.plan().story_id, op: 1 })
        assert.equal(f.run().materialStory.phase, 'done')
        assert(f.run().battle_start_time > 0)
        const alive = f.hp()
        assert(alive.length > 0 && alive.every((r) => r.hp > 0))
        f.hurt(true)
        for (const previous of alive) assert.equal(f.hp().find((r) => r.uuid === previous.uuid).hp, previous.hp - 1)
        f.advanceMs(2)
        for (let phase = 0; !f.run().battle_complete && phase < 8; phase++) {
            f.advanceMs(2)
            f.hurt()
        }
        assert(f.run().battle_complete)
        assert(f.hp().every((r) => r.hp === 0 && r.alive_state === 1))
        assert.equal(f.state().weeklyDungeonRecords[102].success_count, 1)
        const box = f.chest(),
            stamina = f.balance(3),
            quota = f.balance(104)
        assert.equal(box.id, 1510102, 'exact official capture chest')
        const reward = f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: box.id, times: 1 }))
        assert(reward.reward.rewards.length > 0)
        assert.equal(f.balance(3), stamina - 40n)
        assert.equal(f.balance(104), quota - 1n)
        const paid = f.assets()
        assert.deepEqual(
            f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: box.id, times: 1 })).reward.rewards,
            [],
        )
        assert.deepEqual(f.assets(), paid, 'claim retry cannot charge or grant twice')
    } finally {
        f?.close()
        keys.forEach((key, i) => (prior[i] === undefined ? delete process.env[key] : (process.env[key] = prior[i])))
    }
})
