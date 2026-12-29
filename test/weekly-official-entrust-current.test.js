import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWeeklyStoryFixture } from './weekly-story-current-fixture.js'
import { materialCampaignClockSnapshot } from '../src/material-campaign-clock.js'
import { sceneModePayload } from '../src/scene-mode.js'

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
        const modes = f.decode(opening).filter((p) => p.id === 11055)
        assert(modes.length > 0 && modes.every((p) => p.data.mode === 12), 'official single-player weekly mode')
        assert.equal(sceneModePayload(f.tables, { ...f.state(), sharedTeamRun: {} }).mode, 13)
        f.advanceMs(920)
        const epoch = f.nowMs()
        const packets = f.trigger()
        f.assertBossPublishedBeforeStory(packets)
        assert.equal(f.run().materialStory.phase, 'playing')
        const info = (frames) => f.packet(frames, 'CSProtoCurMultiCampaignInfoSync')
        const clock = (frames) => f.packet(frames, 'SCProtoPausableClockSync')
        assert.equal(info(packets).status, 3)
        assert.equal(info(packets).start_time, String(epoch))
        assert.equal(clock(packets).paused, true)
        assert.equal(clock(packets).now_ms, String(epoch))
        f.advanceMs(2797)
        const menu = clock(f.call('GamePause', { operate: true, game_time: String(f.nowMs()) }))
        assert.equal(menu.now_ms, String(epoch))
        assert.equal(menu.total_paused_ms, '2797')
        f.advanceMs(961)
        const skip = f.call('WorldVotingStartReq', { type: 1, params: [String(f.plan().story_id)] })
        assert.equal(clock(skip).total_paused_ms, '3758')
        assert.equal(info(skip).timeline_time, '3758')
        assert.equal(info(skip).start_time, String(epoch))
        assert.equal(f.run().battle_start_time, undefined)
        assert(skip.findIndex((p) => p.id === 11272) < skip.findIndex((p) => p.id === 9513))
        f.advanceMs(143)
        const release = clock(f.call('GamePause', { operate: false, game_time: String(f.nowMs()) }))
        assert.equal(release.paused, true, 'still waiting for story END')
        assert.equal(release.total_paused_ms, '3901')
        const ended = f.call('PlayerStoryStop', { story_id: f.plan().story_id, op: 1 })
        assert.equal(clock(ended).now_ms, String(epoch))
        assert.equal(clock(ended).paused, false)
        assert.equal(info(ended).timeline_time, '3758')
        const introMs = f.nowMs() - epoch
        assert.equal(f.run().materialStory.phase, 'done')
        assert(f.run().battle_start_time > 0)
        f.advanceMs(2000)
        const paused = f.call('GamePause', { operate: true, game_time: String(f.nowMs()) }),
            anchor = f.packet(paused, 'SCProtoPausableClockSync')
        assert.equal(anchor.paused, true)
        f.advanceMs(5000)
        const stopped = materialCampaignClockSnapshot(f.tables, f.state(), f.now(), f.nowMs())
        assert.equal(stopped.paused, true)
        assert.equal(stopped.now_ms, anchor.now_ms)
        const beforeResume = f.protectedState(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9205).rsp) throw Error('weekly-clock-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(
                () => f.call('GamePause', { operate: false, game_time: String(f.nowMs()) }),
                /weekly-clock-codec/,
            )
            assert.deepEqual(f.protectedState(), beforeResume)
        } finally {
            f.protocol.encode = encode
        }
        const resumed = f.packet(
            f.call('GamePause', { operate: false, game_time: String(f.nowMs()) }),
            'SCProtoPausableClockSync',
        )
        assert.equal(resumed.paused, false)
        assert.equal(Number(resumed.total_paused_ms) - introMs, 5000)
        assert.equal(resumed.total_paused_ms, '8901')
        assert.equal(resumed.now_ms, anchor.now_ms)
        const resumeMs = f.nowMs()
        const alive = f.hp()
        assert(alive.length > 0 && alive.every((r) => r.hp > 0))
        f.hurt(true)
        for (const previous of alive) assert.equal(f.hp().find((r) => r.uuid === previous.uuid).hp, previous.hp - 1)
        f.advanceMs(2)
        const victory = []
        const initialGold = f.state().player.basic_info.gold
        for (let phase = 0; !f.run().battle_complete && phase < 8; phase++) {
            f.advanceMs(2)
            victory.push(...f.hurt())
        }
        const weeklyTask = victory
            .filter((p) => p.id === 6601)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(6601).rsp, p.payload).group_infos)
            .flatMap((group) => group.task_infos)
            .find((row) => row.task_id === 1006 && row.task_value === 1)
        assert(weeklyTask, 'the weekly clear must be visible before opening a chest')
        const pass = f.packet(victory, 'SCProtoBattlePassBatchTaskSync')
        assert.equal(pass.one_task.find((row) => row.task_id === 1001202)?.curr_count, 1)
        assert(
            victory.findIndex((p) => p.id === 18006) <
                victory.findIndex(
                    (p) => p.id === 9513 && f.protocol.decode(f.protocol.byId.get(9513).rsp, p.payload).status === 4,
                ),
        )
        const order = [9004, 9518, 9512, 9001, 9002, 9513]
        assert.deepEqual(
            victory
                .filter(
                    (p) =>
                        order.includes(p.id) &&
                        (p.id !== 9513 || f.protocol.decode(f.protocol.byId.get(9513).rsp, p.payload).status === 4),
                )
                .map((p) => p.id),
            order,
        )
        assert.deepEqual(f.packet(victory, 'CSProtoAutoFKSync').u32s, [35751])
        const auto = f.packet(victory, 'CSProtoInstanceInfoSync').infos.find((i) => i.ins_id === 35751)
        assert.equal(auto.ins_star, 7)
        assert.equal(auto.auto_afk_unlocked, true)
        const stars = f.packet(victory, 'CSProtoEntrustOverStarRewardSync')
        assert.deepEqual(
            stars.data.map(({ star, rewards }) => [
                star,
                rewards.src,
                rewards.rewards[0].itemid,
                rewards.rewards[0].itemnum,
            ]),
            [
                [1, 107, 2, 2000],
                [2, 107, 400001, 3],
                [3, 107, 1505002, 4],
            ],
        )
        assert.equal(f.state().player.basic_info.gold, initialGold + 2000)
        assert(victory.findIndex((p) => p.id === 9518) < victory.findIndex((p) => p.id === 9512))
        assert(f.run().battle_complete)
        assert(f.hp().every((r) => r.hp === 0 && r.alive_state === 1))
        assert.equal(f.state().weeklyDungeonRecords[102].success_count, 1)
        // Include each 2 ms hit after the 2 s of play before pausing.
        const afterResume = f.nowMs() - resumeMs
        assert(afterResume > 0 && afterResume < 1000)
        const elapsed = 2000 + afterResume
        assert.equal(f.state().weeklyDungeonRecords[102].clearance_time, String(elapsed))
        const result = f.packet(f.call('MultiCampaignPlayerLoadFinish'), 'CSProtoCurMultiCampaignInfoSync')
        assert.equal(result.clearance_time, String(elapsed))
        assert.equal(result.start_time, String(epoch))
        assert.equal(result.timeline_time, '3758')
        assert.equal(BigInt(result.end_time) - BigInt(result.start_time) - BigInt(afterResume), 2000n)
        const box = f.chest(),
            oldReturn = structuredClone(f.run().return_world),
            stamina = f.balance(3),
            quota = f.balance(104)
        assert.equal(box.id, 1510102, 'exact official capture chest')
        const beforeClaim = f.protectedState(),
            beforeClaimSQL = f.rawSQL().player,
            claimEncode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9002).rsp) throw Error('weekly-claim-state-codec')
                return claimEncode.call(this, type, ...args)
            }
            assert.throws(() => f.call('StaminaBoxGet', { box_id: box.id, times: 1 }), /weekly-claim-state-codec/)
            assert.deepEqual(f.protectedState(), beforeClaim)
            assert.deepEqual(f.rawSQL().player, beforeClaimSQL)
        } finally {
            f.protocol.encode = claimEncode
        }
        const claimed = f.call('StaminaBoxGet', { box_id: box.id, times: 1 }),
            reward = f.reply('StaminaBoxGet', claimed),
            refreshed = f.call('MultiCampaignPlayerLoadFinish'),
            current = f.packet(refreshed, 'CSProtoCurMultiCampaignInfoSync'),
            history = f.packet(refreshed, 'CSProtoMultiCampaignInfoSync').camp[0]
        assert.equal(current.status, 4, 'claiming keeps the current native settlement; idle would enter Exit')
        assert.equal(current.stage_id, 102)
        assert.equal(history.stage_id, 102)
        assert.equal(history.start_time, String(epoch))
        assert.equal(history.end_time, String(f.run().battle_end_ms))
        assert.equal(history.clearance_time, String(elapsed))
        assert.deepEqual(
            claimed.map((p) => p.id).filter((id) => [9609, 9606, 9974, 9002, 9512, 9513, 9103].includes(id)),
            [9609, 9606, 9974, 9002],
        )
        assert.equal(f.packet(claimed, 'CSProtoStaminaBoxSync').boxes[0].finish_time, 0)
        assert.equal(claimed.filter((p) => p.id === 5008).length, 1)
        const player = f.packet(claimed, 'CSProtoSyncPlayerData')
        assert.equal(player.basic_info.exp, f.state().player.basic_info.exp)
        assert.deepEqual(
            player.heros_info.heros.map((h) => h.guid).sort(),
            f
                .run()
                .favor_entry.members.filter((m) => m.owned)
                .map((m) => m.hero_guid)
                .sort(),
        )
        assert.equal(f.packet(claimed, 'SCProtoMultiCampaignRewardClaimedNtf').player_id, f.session().id)
        assert.equal(current.star, 7)
        assert.equal(current.reward_claimed_num, 1, 'native IsChestOpened reads this field')
        assert.equal(f.packet(claimed, 'SCProtoMultiCampaignFinishInfoSync').reward_claimed_num, 1)
        assert(
            claimed.findIndex((p) => p.id === 9609) < claimed.findIndex((p) => p.id === 9974),
            'native claimed-count notification precedes the reward reply',
        )
        assert(
            !claimed.some(
                (p) => p.id === 9513 && f.protocol.decode(f.protocol.byId.get(9513).rsp, p.payload).status === 1,
            ),
            'no transient idle frame can tear down the loaded manager',
        )
        assert.equal(history.status, 4)
        assert.equal(history.star, 7, 'claiming does not erase historical star facts')
        assert(reward.reward.rewards.length > 0)
        assert.equal(reward.extra_reward.src ?? 0, 0)
        for (const item of reward.reward.rewards) {
            const [card] = item.display_items
            assert.equal(item.display_items.length, 1)
            assert.deepEqual([card.itemtype, card.itemid, card.itemnum], [item.itemtype, item.itemid, item.itemnum])
            const sort =
                item.itemtype === 10
                    ? [2, 0]
                    : [f.tables.find('common_item', item.itemid).rarity, f.tables.find('common_item', item.itemid).type]
            assert.deepEqual([item.sort_arg1, item.sort_arg2], sort)
            assert.deepEqual([card.sort_arg1, card.sort_arg2], sort)
        }
        assert(f.run().rewards.every((item) => item.display_items === undefined))
        assert.equal(reward.reward.rewards.find((r) => r.itemtype === 10 && r.itemid === 2).itemnum, 3200)
        assert.equal(reward.reward.rewards.find((r) => r.itemtype === 10 && r.itemid === 10).itemnum, 400)
        assert.equal(reward.reward.rewards.find((r) => r.itemtype === 10 && r.itemid === 11).itemnum, 200)
        assert.equal(f.state().player.basic_info.exp - beforeClaim.player.basic_info.exp, 400)
        assert.equal(f.state().player.basic_info.gold, initialGold + 2000 + 3200)
        assert(!claimed.some((p) => p.id === 9518))
        assert.equal(f.balance(3), stamina - 40n)
        assert.equal(f.balance(104), quota - 1n)
        const paid = f.assets()
        const retry = f.call('StaminaBoxGet', { box_id: box.id, times: 1 })
        assert(!retry.some((p) => p.id === 9609 || p.id === 9606))
        assert.deepEqual(f.reply('StaminaBoxGet', retry).reward.rewards, [])
        assert.deepEqual(f.assets(), paid, 'claim retry cannot charge or grant twice')
        const reconnect = [...f.login(), ...f.ready()]
        assert(![...claimed, ...reconnect].some((p) => p.id === 9004))
        assert(
            f.packet(reconnect, 'CSProtoInstanceInfoSync').infos.some((i) => i.ins_id === 35751 && i.auto_afk_unlocked),
        )
        const restored = f.packet(reconnect, 'CSProtoCurMultiCampaignInfoSync')
        const priorClear = f
            .decode(reconnect)
            .filter((row) => row.id === 9512)
            .flatMap((row) => row.data.camp)
            .filter((row) => row.dungeon_id === 35751)
        assert(priorClear.length > 0)
        for (const row of priorClear) {
            assert.deepEqual(row, history)
            assert.equal(row.status, 4)
            assert(!row.reward_claimed_num && !row.map_id && !row.timeline_time)
        }
        assert.equal(restored.status, 4, 'a paid-run reconnect must still initialize the current dungeon data')
        assert.equal(restored.star, 7)
        assert.equal(restored.reward_claimed_num, 1)
        assert.equal(restored.stage_id, 102)
        assert.equal(restored.clearance_time, String(elapsed))
        assert.equal(restored.timeline_time, '3758')
        assert.equal(restored.start_time, String(epoch))
        const restarted = f.call('MultiCampaignRestart'),
            fresh = f.packet(restarted, 'CSProtoCurMultiCampaignInfoSync')
        assert.equal(fresh.reward_claimed_num, 0, 'explicit0 clears an opened flag from the previous run')
        assert.equal(fresh.star, 0)
        assert.equal(f.balance(3), stamina - 40n)
        assert.equal(f.balance(104), quota - 1n)
        const quit = f.call('MultiCampaignQuit'),
            exited = f.packet(quit, 'CSProtoCurMultiCampaignInfoSync')
        assert.equal(exited.status, 1, 'only explicit quit releases the current native dungeon')
        assert.equal(f.state().world.map_id, oldReturn.map_id)
    } finally {
        f?.close()
        keys.forEach((key, i) => (prior[i] === undefined ? delete process.env[key] : (process.env[key] = prior[i])))
    }
})
