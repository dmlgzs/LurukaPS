import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { parseRewards } from '../src/rewards.js'

test('current daily login task pays the first value tier once, publishes it before reply and preserves claims on cold login', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-first-claim-current-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'daily-first-claim-current'
    let f = achievementFixture(name, file)
    const state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        response = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id)),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        rewards = (rows) =>
            rows.map((r) => [r.itemtype, r.itemid, r.itemnum]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
    try {
        assert.equal(state().starterProfile.mode, 'normal')
        const task = f.tables.get('activity').find((r) => r.taskType === 1 && r.finishCondition === '12001#1'),
            tiers = f.tables
                .get('activity_reward')
                .filter((r) => r.taskType === 1)
                .sort((a, b) => a.requireActivity - b.requireActivity),
            tier = tiers[0]
        assert(task)
        assert.equal(task.reward, tier.requireActivity)
        // The real initial EnterGame produced this fact. No all-task event
        // injection is used to reach the first daily chest.
        assert.equal(state().dailyActive.day.counts[12001], 1)
        const initial = decode(f.entryPackets.find((p) => p.id === 6601))
        const completion = f.entryPackets.find((p) => p.id === 6602)
        assert(completion)
        assert(f.entryPackets.indexOf(completion) < f.entryPackets.findIndex((p) => p.id === 6601))
        assert.deepEqual(decode(completion).task_infos, [{ task_id: task.id, task_value: 1, task_status: 1 }])
        assert.equal(initial.group_infos.flatMap((g) => g.task_infos).length, 20)
        f.store.transact(f.session.id, 0, (s) => {
            // Independent already-unlocked UI checkpoint, not a chapter replay.
            qualifyCurrentCombatWorld(f.tables, s)
            s.taskRecords.push({ task_id: 106013, count: 1, time: 1799999900 })
            f.game.systemUnlocks.prepare(s)
        })
        assert(!state().player.basic_info.lock_system.includes(11))
        assert.throws(() => f.call('GetActiveValueReward', { u32: 1 }), { code: ErrorCode.ActiveValueNotEnough })
        const claimed = f.call('GetActiveReward', { u32s: [task.id] })
        const groups = decode(claimed.find((p) => p.id === 6601)).group_infos
        assert.equal(groups.length, 1)
        assert.deepEqual(groups[0].task_infos, [{ task_id: task.id, task_value: 1, task_status: 2 }])
        assert.equal(groups[0].active_value, 20)
        assert(!claimed.some((p) => p.id === 6602))
        assert.equal(state().dailyActive.day.active, task.reward)
        assert.deepEqual(state().dailyActive.day.claimed, [task.id])
        const before = state(),
            saved = disk(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (
                type === f.protocol.byId.get(6601).rsp &&
                value.group_infos?.some((g) => g.task_type === 1 && g.reward_ids.includes(tier.id))
            )
                throw new Error('daily first reward codec failure')
            return encode.call(this, type, value)
        }
        assert.throws(() => f.call('GetActiveValueReward', { u32: 1 }), /daily first reward codec failure/)
        f.protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const packets = f.call('GetActiveValueReward', { u32: 1 }),
            award = response(packets, 'GetActiveValueReward'),
            ack = packets.findIndex((p) => p.id === 6702)
        assert.deepEqual(rewards(award.rewards), rewards(parseRewards(tier.reward)))
        assert.equal(state().player.basic_info.diamond - before.player.basic_info.diamond, 5)
        assert.equal(state().player.basic_info.gold - before.player.basic_info.gold, 1000)
        const material = (s) =>
            s.player.sbag_infos.items.filter((r) => r.itemid === 400001).reduce((n, r) => n + r.itemnum, 0)
        assert.equal(material(state()) - material(before), 1)
        assert(packets.findIndex((p) => p.id === 5008) >= 0 && packets.findIndex((p) => p.id === 5008) < ack)
        assert(packets.findIndex((p) => p.id === 6601) >= 0 && packets.findIndex((p) => p.id === 6601) < ack)
        assert.deepEqual(state().dailyActive.day.rewardIds, [tier.id])
        const committed = state()
        assert.deepEqual(response(f.call('GetActiveValueReward', { u32: 1 }), 'GetActiveValueReward').rewards, [])
        assert.equal(state().player.basic_info.diamond, committed.player.basic_info.diamond)
        assert.equal(material(state()), material(committed))
        f.store.close()
        f = achievementFixture(name, file)
        assert(!f.entryPackets.some((p) => p.id === 6602))
        assert.equal(
            decode(f.entryPackets.find((p) => p.id === 6601)).group_infos.flatMap((g) => g.task_infos).length,
            20,
        )
        assert.equal(state().dailyActive.day.counts[12001], 1)
        assert.deepEqual(state().dailyActive.day.claimed, [task.id])
        assert.deepEqual(state().dailyActive.day.rewardIds, [tier.id])
        assert.deepEqual(response(f.call('GetActiveValueReward', { u32: 1 }), 'GetActiveValueReward').rewards, [])
        assert.equal(state().player.basic_info.diamond, committed.player.basic_info.diamond)
        assert.equal(material(state()), material(committed))
    } finally {
        f.store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
