import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('new material stars grant once before settlement, notify auto battle once, and never multiply with paid shares', () => {
    const f = materialServerFixture('material-first-star', { previousClears: [10201] })
    const read = (packets, name) => {
        const p = f.protocol.byName.get(name)
        return packets.filter((v) => v.id === p.id).map((v) => f.protocol.decode(p.rsp, v.payload))
    }
    const amount = (state) =>
        state.player.sbag_infos.items.filter((v) => v.itemid === 400001).reduce((sum, v) => sum + v.itemnum, 0)
    try {
        f.begin(10202)
        const beforeAmount = amount(f.state()),
            material = f.tables.find('dungeon_material', 10202),
            stages = f.catalog.stages(10202, 'material'),
            last = stages.filter((v) => v.type === 50).at(-1)
        while (f.run().stage_index < last.index) {
            const packets = f.advance()
            assert.equal(read(packets, 'CSProtoEntrustOverStarRewardSync').length, 0)
            assert.equal(read(packets, 'CSProtoAutoFKSync').length, 0)
        }
        const original = material.challengeReward,
            before = structuredClone(f.state())
        material.challengeReward = original
            .split('|')
            .map((id, index) => (index === 2 ? '4294967295' : id))
            .join('|')
        try {
            assert.throws(
                () => f.advance(),
                (e) => e.code === ErrorCode.GameConfig,
            )
        } finally {
            material.challengeReward = original
        }
        assert.deepEqual(f.state(), before, 'a late star-pool error rolls back earlier star grants and the clear')
        const encode = f.protocol.encode,
            type = f.protocol.byName.get('CSProtoAutoFKSync').rsp
        f.protocol.encode = function (name, data) {
            if (name === type) throw Error('material-unlock-codec')
            return encode.call(this, name, data)
        }
        try {
            assert.throws(() => f.advance(), /material-unlock-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'notice encoding cannot consume first-star rewards')
        const won = f.advance(),
            rewards = read(won, 'CSProtoEntrustOverStarRewardSync')
        assert.equal(f.run().battle_complete, true)
        const progress = read(won, 'CSProtoDailyActiveInfoSync')
        assert.equal(progress.length, 1, 'one activity snapshot for the entire last wave')
        const kills = progress[0].group_infos.flatMap((group) => group.task_infos).find((row) => row.task_id === 7)
        assert.equal(kills.task_value, f.state().dailyActive.day.counts[12002])
        assert(kills.task_value > 1)
        assert.equal(rewards.length, 1)
        for (const row of rewards[0].data) {
            const item = row.rewards.rewards[0]
            const [card] = item.display_items
            assert.deepEqual(
                [card.itemid, card.itemnum, card.sort_arg1, card.sort_arg2],
                [400001, item.itemnum, 1, 400],
            )
        }
        assert.deepEqual(
            rewards[0].data.map((r) => r.rewards.src),
            [107, 107, 107],
        )
        assert.deepEqual(
            rewards[0].data.map((r) => [r.star, r.rewards.rewards[0].itemid, r.rewards.rewards[0].itemnum]),
            [
                [1, 400001, 2],
                [2, 400001, 3],
                [3, 400001, 4],
            ],
        )
        assert.equal(amount(f.state()), beforeAmount + 9)
        assert.deepEqual(read(won, 'CSProtoAutoFKSync'), [{ u32s: [material.dungeonId] }])
        const settlement = won.findIndex((p) => p.id === f.protocol.byName.get('CSProtoCurMultiCampaignInfoSync').id)
        for (const name of ['CSProtoEntrustOverStarRewardSync', 'CSProtoAutoFKSync'])
            assert(
                won.findIndex((p) => p.id === f.protocol.byName.get(name).id) < settlement,
                'reward cache and unlock notice must precede PageMultiSettlementNew.OnPreOpen',
            )
        const settlementOrder = (frames) => frames.map((p) => p.id).filter((id) => [11600, 9002, 9513].includes(id))
        assert.deepEqual(settlementOrder(won), [11600, 9002, 9513])
        assert.equal(f.state().materialDungeonRecords[10202].material_star, 7)
        const materialWire = read(won, 'SCProtoDungeonMaterialInfoSync')[0].infos.find((x) => x.material_id === 10202)
        assert.equal(materialWire.success_count, 1)
        assert.equal(materialWire.difficulty_id, 0)
        assert.equal(materialWire.success_time, '0')
        assert.equal(f.state().materialDungeonRecords[10202].difficulty_id, material.diff)
        const loaded = f.call('MultiCampaignPlayerLoadFinish')
        assert.deepEqual(settlementOrder(loaded), [11600, 9002, 9513])
        assert.equal(read(loaded, 'CSProtoAutoFKSync').length, 0)
        assert.equal(read(loaded, 'CSProtoEntrustOverStarRewardSync').length, 0)
        const chest = f.chest(),
            originalDrop = chest.drop,
            beforeClaim = structuredClone(f.state())
        chest.drop = 4294967295
        try {
            assert.throws(
                () => f.call('StaminaBoxGet', { box_id: chest.id, times: 3 }),
                (e) => e.code === ErrorCode.GameConfig,
            )
            assert.deepEqual(f.state(), beforeClaim, 'base-pool failure still rolls back the paid claim cost')
        } finally {
            chest.drop = originalDrop
        }
        const claim = () => f.call('StaminaBoxGet', { box_id: f.chest().id, times: 3 })
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === f.protocol.byId.get(9606).rsp) throw Error('chest-notice-codec')
                return encode.call(this, name, ...args)
            }
            assert.throws(claim, /chest-notice-codec/)
            assert.deepEqual(f.state(), beforeClaim)
        } finally {
            f.protocol.encode = encode
        }
        const paid = claim()
        const updates = read(paid, 'CSProtoSyncPlayerData')
        assert.equal(updates.length, 1)
        const members = f
            .run()
            .favor_entry.members.filter((m) => m.owned)
            .map((m) => m.hero_guid)
        const profiles = updates[0].heros_info.heros
        assert.deepEqual(profiles.map((h) => h.guid).sort(), members.sort())
        for (const hero of profiles) {
            const saved = f.state().player.heros_info.heros.find((h) => h.guid === hero.guid)
            for (const key of ['hero_lv', 'hero_exp', 'favorability_lv', 'favorability_exp'])
                assert.equal(hero[key] ?? 0, saved[key] ?? 0)
        }
        assert.equal(updates[0].group_mgrs?.length ?? 0, 0)
        assert.ok(updates[0].sbag_infos.items.some((item) => item.itemid === 400001))
        assert.deepEqual(
            paid.map((p) => p.id).filter((id) => [9609, 9606, 9974, 9002, 9512, 9513, 11600, 9103].includes(id)),
            [9609, 9606, 9974, 9002],
        )
        assert.deepEqual(read(paid, 'SCProtoMultiCampaignFinishInfoSync'), [{ reward_claimed_num: 1 }])
        assert.deepEqual(read(paid, 'SCProtoMultiCampaignRewardClaimedNtf'), [
            { player_id: f.state().player.basic_info.id },
        ])
        assert.equal(f.run().scene_objects.find((o) => o.obj_id === chest.worldmapid).complete, true)
        const opened = f.reply('StaminaBoxSync', paid).boxes[0]
        assert.equal(opened.stage_id, material.dungeonId)
        assert.equal(opened.stage_type, 4)
        assert.equal(opened.map_id, 0)
        assert.equal(opened.box_count, 1)
        assert.equal(opened.finish_time, 0)
        assert.equal(opened.box_count_time, f.game.clock())
        assert.equal(opened.up_time, opened.box_count_time)
        assert.equal(f.run().claim_times, 3)
        assert.equal(f.reply('StaminaBoxGet', paid).reward.rewards.find((r) => r.itemid === 400001).itemnum, 36)
        assert.equal(amount(f.state()), beforeAmount + 45)
        const stable = amount(f.state())
        f.advanceMs(3000)
        assert(!claim().some((p) => p.id === 9609 || p.id === 9606))
        assert.equal(amount(f.state()), stable)
        const reentry = f.login()
        assert.equal(read(reentry, 'CSProtoCurMultiCampaignInfoSync')[0].stage_id, material.id)
        assert.equal(read(reentry, 'CSProtoCurMultiCampaignInfoSync')[0].reward_claimed_num, 1)
        assert.equal(read(reentry, 'CSProtoAutoFKSync').length, 0)
        assert.deepEqual(settlementOrder(reentry), [11600, 9002, 9513])
        assert.deepEqual(f.reply('StaminaBoxSync', reentry).boxes[0], opened)
        f.call('MultiCampaignRestart')
        const again = []
        while (!f.run().battle_complete) again.push(...f.advance())
        assert.equal(read(again, 'CSProtoAutoFKSync').length, 0)
        assert.equal(read(again, 'CSProtoEntrustOverStarRewardSync').length, 0)
        assert.equal(amount(f.state()), stable, 'already earned stars do not grant again')
        const quit = f.call('MultiCampaignQuit')
        assert.deepEqual(settlementOrder(quit), [9513])
        assert.equal(f.reply('CurMultiCampaignInfoSync', quit).status, 1)
    } finally {
        f.close()
    }
})
