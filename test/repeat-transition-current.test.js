import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { qualifiedRepeatFixture as setup } from './repeat-clear-fixture.js'

test('first victory sends 10508 before settlement without requiring chest, exit or reload', (t) => {
    const f = setup('repeat-first-victory')
    t.after(() => f.close())
    f.readyLast(10101)
    const count = (id) =>
        f
            .state()
            .player.sbag_infos.items.filter((i) => i.itemid === id)
            .reduce((n, i) => n + i.itemnum, 0)
    const wallet = (id) => BigInt(f.state().player.attr_infos.attrs.find((r) => r.attr_id === id)?.attr_val ?? 0)
    const before = structuredClone(f.state()),
        items = [count(1600031), count(400000)],
        gold = wallet(2),
        stamina = wallet(3)
    const packet = f.game.packet
    try {
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoRepeatEventFirstPassReward') throw Error('repeat-first-notice')
            return packet.call(this, name, ...args)
        }
        assert.throws(() => f.advance(), /repeat-first-notice/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.game.packet = packet
    }
    const frames = f.advance()
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const reward = frames.findIndex((p) => p.id === 10508)
    const victory = frames.findIndex((p) => p.id === 9505 && decode(p).status === 3)
    assert(reward >= 0 && reward < victory)
    assert.deepEqual(
        frames
            .slice(0, victory)
            .filter((p) => p.id === 9004)
            .flatMap((p) => decode(p).u32s),
        [f.run().dungeon_id],
    )
    const paid = decode(frames[reward])
    assert.deepEqual([paid.event_id, paid.level_id], [10001, 10101])
    assert.deepEqual(
        paid.rewards.rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
        [
            [3, 1600031, 1],
            [3, 400000, 5],
            [10, 2, 500],
        ],
    )
    assert.deepEqual([count(1600031), count(400000), wallet(2)], [items[0] + 1, items[1] + 5, gold + 500n])
    assert.equal(wallet(3), stamina)
    assert.equal(f.run().chest_claimed, undefined)
    const receipt = f.state().repeatEvent.levels['10001:10101']
    assert.equal(receipt.public_data.frist_pass_reward_fetched, true)
    assert(!receipt.mode_save_data[0].free_stamina_used)
    assert.equal(receipt.public_data.daily_count, 1)
    assert(!f.login().some((p) => p.id === 10508))
    assert(!f.call('StaminaBoxGet', { box_id: f.chest().id, times: 1 }).some((p) => p.id === 10508))
    assert.equal(wallet(3), stamina)
    assert(!f.call('CampaignQuit').some((p) => p.id === 10508))
    assert.equal(count(1600031), items[0] + 1)
})

test('9974 closes only the current repeat chest and replays neither the victory nor its waves', (t) => {
    const f = setup('repeat-chest-close-current')
    t.after(() => f.close())
    const partner = f.state().player.heros_info.heros.find((h) => h.conf_id === 107002)
    f.edit((s) => {
        const manager = s.player.group_mgrs.find((m) => m.type === 1)
        const group = manager.groups.find((g) => g.id === manager.cur_group)
        group.heros = [
            { hero_id: group.control, pet_id: '0' },
            { hero_id: partner.guid, pet_id: '0' },
        ]
    })
    f.win(10101)
    const box = f.chest(),
        claim = () => f.call('StaminaBoxGet', { box_id: box.id, times: 1 })
    const before = structuredClone(f.state()),
        encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(9002).rsp) throw Error('chest-close-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(claim, /chest-close-codec/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.protocol.encode = encode
    }
    const packets = claim()
    const read = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const ids = packets.map((p) => p.id)
    assert.equal(ids.filter((id) => id === 5008).length, 1)
    const actors = read(packets.find((p) => p.id === 5008)).heros_info.heros
    const earned = actors.find((h) => h.guid === partner.guid)
    assert.ok(earned.favorability_exp > (partner.favorability_exp ?? 0))
    assert.equal(
        earned.favorability_exp,
        f.state().player.heros_info.heros.find((h) => h.guid === partner.guid).favorability_exp,
    )
    assert.ok(ids.indexOf(10501) >= 0 && ids.indexOf(10501) < ids.indexOf(9974))
    assert.ok(ids.indexOf(9974) < ids.indexOf(9002))
    assert.ok(!ids.some((id) => [9505, 9590, 10500, 10508, 11055].includes(id)))
    assert.equal(read(packets.find((p) => p.id === 9002)).boxes[0].finish_time, 0)
    const changes = packets.filter((p) => p.id === 9103).map(read)
    assert.equal(changes.length, 1)
    assert.equal(changes[0].cmd, 47)
    assert.deepEqual(
        changes[0].map_info.objs.map((o) => [o.obj_id, o.complete]),
        [[box.worldmapid, true]],
    )
    assert.equal(f.run().scene_objects.find((o) => o.obj_id === box.worldmapid).complete, true)
    const paid = structuredClone(f.run())
    const again = claim()
    assert.deepEqual(
        again.map((p) => p.id),
        [9974],
    )
    assert.deepEqual(read(again[0]).reward.rewards, [])
    assert.deepEqual(f.run(), paid)
    const restored = f.login()
    assert.equal(read(restored.find((p) => p.id === 9002)).boxes[0].finish_time, 0)
    assert.ok(!f.call('CampaignQuit').some((p) => p.id === 9002))
})

test('9133 publishes one completed chest and a later 9974 cannot charge or grant again', (t) => {
    const f = setup('repeat-chest-interaction')
    t.after(() => f.close())
    f.win(10101)
    const chest = f.chest()
    const frames = f.interact(chest.worldmapid)
    const read = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    assert.equal(f.run().chest_claimed, true)
    assert.ok(!frames.some((p) => [9505, 10500, 11055].includes(p.id)))
    const updates = frames.filter((p) => p.id === 9103).map(read)
    assert.equal(updates.length, 1)
    assert.deepEqual(
        updates[0].map_info.objs.map((o) => [o.obj_id, o.complete]),
        [[chest.worldmapid, true]],
    )
    assert.equal(read(frames.find((p) => p.id === 9002)).boxes[0].finish_time, 0)
    const before = structuredClone(f.state().player)
    const replay = f.call('StaminaBoxGet', { box_id: chest.id, times: 1 })
    assert.deepEqual(
        replay.map((p) => p.id),
        [9974],
    )
    assert.deepEqual(read(replay[0]).reward.rewards, [])
    assert.deepEqual(f.state().player, before)
})

test('9503 skips the old live chest after cancelling a repeat reward and keeps the first-pass receipt', (t) => {
    const f = setup('repeat-exit-unclaimed-current')
    t.after(() => f.close())
    f.win(10101)
    const record = structuredClone(f.state().repeatEvent)
    const out = f.call('CampaignQuit')
    assert.ok(out.some((p) => p.id === 9505))
    assert.ok(!out.some((p) => [9002, 10500, 10508].includes(p.id)))
    assert.deepEqual(f.state().repeatEvent, record)
    assert.ok(!f.run())
})

test('last wave uses the current death receipt when a previously defeated enemy leaves the hot cache', (t) => {
    const f = setup('repeat-wave-terminal-current')
    t.after(() => f.close())
    const object = f.readyLast(10101)
    const s = f.state()
    const hero = s.player.heros_info.heros.find((h) => h.type === 1).guid
    const victims = Object.values(s.combat.entities).filter((e) => e.object_id === object)
    assert.equal(victims.length, 6)
    const [first, ...others] = victims
    const hurt = (actors) => {
        f.time(f.now() + 1)
        return f.call('BattleInfoReduce', {
            base_time: String(f.now() * 1000),
            uint64_dic: [hero, ...actors.map((e) => e.uuid)],
            battle_info: actors.map((e, i) => ({
                hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -e.hp },
            })),
        })
    }
    hurt([first])
    assert.equal(f.run().battle_complete, undefined)
    assert.equal(f.state().combat.enemyTerminals[first.uuid].hp, 0)
    f.edit((s) => {
        delete s.combat.entities[first.uuid]
    })
    assert(!f.state().combat.entities[first.uuid])
    const frames = hurt(others)
    assert(others.every((e) => f.state().combat.entities[e.uuid].hp === 0))
    assert.equal(f.run().status, 3)
    assert.equal(frames.filter((p) => p.id === 10508).length, 1)
    assert.equal(f.state().combat.entities[first.uuid].hp, 0)
    assert.deepEqual(f.state().worldObjects['6558:' + object].expand_data.battle_group.world_indexes, [])
    assert.equal(f.state().repeatEvent.levels['10001:10101'].mode_save_data[0].win_count, 1)
})

test('10503 retry before renewed combat keeps the new instance, reward ledger and entry roster', (t) => {
    const f = setup('repeat-rematch-current')
    t.after(() => f.close())
    const win = f.win(10101)
    const enter = () => f.call('RepeatEventReEnterLevelReq', f.request(10101))
    const ledger = structuredClone(f.state().repeatEvent)
    const accepted = enter()
    const active = f.run()
    assert.equal(active.instance_id, win.instance_id + 1)
    assert(accepted.some((p) => p.id === 9103))
    assert(!accepted.some((p) => p.id === 10508))
    const replay = enter()
    assert.equal(f.run().instance_id, active.instance_id)
    assert.deepEqual(f.run().repeat_formation, active.repeat_formation)
    assert.deepEqual(f.state().repeatEvent, ledger)
    assert.equal(replay.filter((p) => p.id === 10503).length, 1)
    assert(!replay.some((p) => [9103, 10508, 10800, 10500].includes(p.id)))
    f.call('MultiCampaignPlayerLoadFinish')
    f.finish()
    assert.equal(f.state().repeatEvent.levels['10001:10101'].mode_save_data[0].win_count, 2)
    enter()
    assert.equal(f.run().instance_id, active.instance_id + 1)
})

test('10502 from repeat settlement advances directly to the next level and 9501 preserves the retry route', () => {
    const f = setup('repeat-settlement-next')
    const enter = (level) => f.call('RepeatEventEnterLevelReq', f.request(level))
    try {
        f.readyLast(10101)
        const firstFrames = f.advance()
        assert.equal(firstFrames.filter((p) => p.id === 10508).length, 1)
        const first = f.run()
        assert.ok(first.battle_complete)
        assert.equal(first.chest_claimed, undefined)
        const prior = f.state()
        assert.throws(
            () => enter(10103),
            (e) => e.code === ErrorCode.RepeatEventLevelLocked,
        )
        assert.throws(
            () => enter(10101),
            (e) => e.code === ErrorCode.InDungeon,
        )
        const encode = f.protocol.encode.bind(f.protocol)
        try {
            f.protocol.encode = (type, value, ...args) => {
                if (type === f.protocol.byId.get(10502).rsp) throw Error('next level ack failed')
                return encode(type, value, ...args)
            }
            assert.throws(() => enter(10102), /next level ack failed/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), prior)
        const packets = enter(10102)
        const next = f.run()
        assert.equal(packets.filter((p) => p.id === 10508).length, 0, 'the previous victory already delivered 10508')
        assert.equal(packets.filter((p) => p.id === 10502).length, 1)
        assert.deepEqual(next.return_world, first.return_world)
        assert.equal(next.instance_id, first.instance_id + 1)
        assert.equal(next.repeat_formation.instance_id, next.instance_id)
        assert.equal(next.map_id, 6559)
        assert.equal(next.repeat_event.level, 10102)
        assert.equal(next.stage_index, 1)
        assert.ok(!next.battle_complete)
        const saved = f.state().repeatEvent.levels['10001:10101']
        assert.equal(saved.mode_save_data[0].win_count, 1)
        assert.ok(!saved.mode_save_data[0].free_stamina_used)
        assert.equal(saved.public_data.frist_pass_reward_fetched, true)
        assert.throws(
            () => enter(10102),
            (e) => e.code === ErrorCode.InDungeon,
        )
        f.call('MultiCampaignPlayerLoadFinish')
        f.advance()
        f.call('EndDungeonScene', { result: 4 })
        assert.equal(f.run().status, 4)
        f.call('CampaignRestart')
        const retry = f.run()
        assert.deepEqual(retry.repeat_event, next.repeat_event)
        assert.equal(retry.repeat_formation.instance_id, retry.instance_id)
        assert.equal(retry.instance_id, next.instance_id + 1)
        f.call('CampaignRestart')
        assert.equal(f.run().instance_id, retry.instance_id)
        f.call('MultiCampaignPlayerLoadFinish')
        const notices = []
        while (!f.run().battle_complete && notices.length < 12) notices.push(f.advance())
        assert.equal(notices.flat().filter((p) => p.id === 10508).length, 1)
        assert.equal(f.state().repeatEvent.levels['10001:10102'].public_data.daily_count, 1)
        const quit = f.call('CampaignQuit')
        assert.equal(quit.filter((p) => p.id === 10508).length, 0)
        assert.equal(f.state().world.map_id, first.return_world.map_id)
        assert.deepEqual(f.state().world.pos, first.return_world.pos)
        assert.deepEqual(f.state().repeatEvent.levels['10001:10101'], saved)
    } finally {
        f.close()
    }
})
