import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantRewards } from '../src/rewards.js'
import { petGrade } from '../src/pets.js'
import { favorDay } from '../src/pet-favor.js'

test('ordinary static world kills and capture use current reward packets once per life with owned pet credit, atomic persistence and new-generation claims', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'world-enemy-rewards-')),
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG,
        f = petModelFixture('ordinary-world-rewards-current'),
        objectId = 4500033,
        map = 100,
        ids = Array.from({ length: 3 }, (_, slot) =>
            ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(objectId)).toString(),
        ),
        world = new WorldObjectCatalog(f.tables),
        p = f.protocol,
        fields = (r) => ({ itemtype: r.itemtype, itemid: r.itemid, itemnum: r.itemnum }),
        decode = (frames, name) => {
            const entry = p.byName.get(name),
                frame = frames.find((r) => r.id === entry.id)
            assert(frame, name + ' missing')
            return p.decode(entry.rsp, frame.payload)
        },
        rewards = (frames) =>
            frames
                .filter((r) => r.id === p.byName.get('CSProtoFightReward').id)
                .map((r) => p.decode(p.byId.get(r.id).rsp, r.payload)),
        item = (id) =>
            f
                .state()
                .player.sbag_infos.items.filter((r) => r.itemid === id)
                .reduce((n, r) => n + r.itemnum, 0),
        dust = () => BigInt(f.state().player.attr_infos.attrs.find((r) => r.attr_id === 706)?.attr_val ?? '0'),
        wallet = () => ({
            items: [302025, 302024, 360005].map(item),
            dust: dust(),
            pets: f.state().pets.map((r) => r.guid),
        }),
        snapshot = () => ({
            state: structuredClone(f.state()),
            sql: committedPlayer(f.store, f.session.id),
            pending: structuredClone([...f.store.pending]),
            cache: structuredClone(f.session.syncCache),
        })
    let now = 1800000000,
        damage = 1
    f.game.clock = () => now
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(directory, 'source-warnings.jsonl')
    const encode = p.encode.bind(p)
    try {
        f.store.transact(f.session.id, now, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { pet: true })
            const m = s.player.group_mgrs.find((row) => row.type === 1)
            const group = m.groups.find((row) => row.id === m.cur_group)
            const partner = s.player.heros_info.heros.find((h) => h.conf_id === 107002)
            group.heros = [
                { hero_id: group.control, pet_id: '0' },
                { hero_id: partner.guid, pet_id: '0' },
            ]
            Object.assign(partner, { hero_lv: 1, hero_exp: 9, fight_favorability_exp: 99, favorability_exp: 0 })
            s.fightFavorDay = favorDay(f.tables, now)
            s.pets.find((r) => r.config_id === 500001).exp = 9
            // A below-cap resource qualification, not invented drop history.
            const row = s.player.attr_infos.attrs.find((r) => r.attr_id === 706)
            if (row) row.attr_val = '0'
            else s.player.attr_infos.attrs.push({ attr_id: 706, attr_val: '0' })
            grantRewards(f.tables, s, [{ itemtype: 3, itemid: 1000001, itemnum: 1 }])
        })
        f.call('EnterWorldMap', { map_id: map, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((m) => m.type === 1),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control,
            pet = f.state().pets.find((r) => r.config_id === 500001).guid
        f.call('WearPet', { hero_guid: hero, pet_guid: pet })
        f.call('StateUpdate', {
            move_msg: { map_id: map, move: [{ uuid: hero, info: { pos: world.object(map, objectId).pos, angle: 0 } }] },
        })
        f.call('TryCreateWorldObj', { objs: ids })
        assert.equal(f.state().worldObjects['100:' + objectId].expand_data.random_battle_group.record_group_id, 5151)
        const hit = (id, from = hero) => ({
            base_time: String(now * 1000),
            uint64_dic: [from, id],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -enemyDefinition(f.tables, f.state(), id).max_hp,
                        dmg_inc_id: damage++,
                        verify_info: { op_time: '0' },
                    },
                },
            ],
        })
        const first = hit(ids[0]),
            before = snapshot(),
            rewardSchema = p.byName.get('CSProtoFightReward').rsp
        p.encode = (name, value) => {
            if (name === rewardSchema) throw Error('normal-reward-codec')
            return encode(name, value)
        }
        assert.throws(() => f.call('BattleInfoReduce', first), /normal-reward-codec/)
        assert.deepEqual(snapshot(), before)
        p.encode = encode
        const start = wallet(),
            frames = f.call('BattleInfoReduce', first),
            paid = rewards(frames)
        assert.equal(paid.length, 1)
        assert.equal(paid[0].obj_id, ids[0])
        assert.equal(paid[0].reason, 0)
        const actor = (s) => s.player.heros_info.heros.find((h) => h.conf_id === 107002)
        const carrier = (s) => s.pets.find((row) => row.guid === pet)
        const gain = paid[0].rewards.rewards.find((r) => r.itemid === 11).itemnum
        assert.equal(gain, enemyDefinition(f.tables, f.state(), ids[0]).level <= 5 ? 4 : 8)
        assert.deepEqual(paid[0].rewards.rewards.map(fields), [
            { itemtype: 10, itemid: 5, itemnum: 10 },
            { itemtype: 10, itemid: 2, itemnum: 8 },
            { itemtype: 10, itemid: 11, itemnum: gain },
            { itemtype: 10, itemid: 14, itemnum: gain },
            { itemtype: 10, itemid: 4, itemnum: 1 },
            { itemtype: 3, itemid: 302025, itemnum: 2 },
            { itemtype: 3, itemid: 302024, itemnum: 2 },
            { itemtype: 3, itemid: 360005, itemnum: 1 },
        ])
        assert.deepEqual(paid[0].element_rewards.rewards.map(fields), [{ itemtype: 10, itemid: 706, itemnum: 4 }])
        assert.equal(paid[0].rewards.src, 79)
        assert.equal(paid[0].element_rewards.src, 79)
        for (const item of [...paid[0].rewards.rewards, ...paid[0].element_rewards.rewards]) {
            const row = f.tables.find(item.itemtype === 3 ? 'common_item' : 'currency', item.itemid)
            assert.equal(item.sort_arg1, row.rarity ?? row.quality)
            assert.equal(item.sort_arg2, row.type ?? 0)
            assert.equal(item.display_items.length, 1)
            assert.equal(item.display_items[0].itemnum, item.itemnum)
        }
        assert.equal(f.state().player.basic_info.gold, before.state.player.basic_info.gold + 8)
        assert.equal(actor(f.state()).fight_favorability_exp, 100)
        assert.equal(actor(f.state()).favorability_exp, 1)
        assert.deepEqual([actor(f.state()).hero_lv, actor(f.state()).hero_exp], [2, gain - 1])
        assert.deepEqual(
            [carrier(f.state()).lv, carrier(f.state()).exp, carrier(f.state()).favor_val],
            [2, gain - 1, 10],
        )
        const completed = decode(frames, 'CSProtoActiveTaskComplete').task_infos
        assert.deepEqual(
            completed.map((r) => [r.task_id, r.task_value, r.task_status]),
            [
                [3, 1, 1],
                [5, 1, 1],
            ],
        )
        assert.equal(frames.filter((r) => r.id === 6601).length, 1)
        const journey = decode(frames, 'SCProtoJourneySync').journey_target.find((r) => r.target_id === 4050009)
        assert.equal(journey.target_progress[0].condition_val, 1)
        assert.equal(journey.target_reward_status, 1)
        assert.equal(f.state().player.heros_info.heros.find((h) => h.guid === hero).fight_favorability_exp ?? 0, 0)
        const personalBalances = (s) => s.player.attr_infos.attrs.filter((a) => [4, 5, 11, 14].includes(a.attr_id))
        assert.deepEqual(personalBalances(f.state()), personalBalances(before.state))
        assert(frames.some((p) => p.id === 6517))
        assert(frames.some((p) => p.id === 10006))
        assert.deepEqual(
            wallet().items,
            start.items.map((n, i) => n + [2, 2, 1][i]),
        )
        assert.equal(dust(), start.dust + 4n)
        const receipt = f.state().combat.enemyActivations[ids[0]].world_rewards['0']
        assert.equal(receipt.kind, 'kill')
        const persisted = committedPlayer(f.store, f.session.id).persisted
        assert.deepEqual(persisted.combat.enemyActivations[ids[0]].world_rewards['0'], receipt)
        assert.equal(persisted.combat.entities[ids[0]].hp, 0)
        assert.equal(actor(persisted).fight_favorability_exp, 100)
        assert.equal(carrier(persisted).favor_val, 10)
        assert.equal(persisted.dailyActive.day.counts[15000], 1)
        assert.equal(persisted.dailyActive.day.counts[15002], 1)
        assert.equal(persisted.journey.targets[4050009].complete, true)
        assert.equal(carrier(persisted).grade, petGrade(f.tables, carrier(persisted)))
        const credited = frames
            .filter((frame) => frame.id === 5008)
            .map((frame) => p.decode(p.byId.get(5008).rsp, frame.payload))
            .filter((data) => data.heros_info?.heros?.some((hero) => hero.guid === actor(persisted).guid))
        assert.equal(credited.length, 1)
        assert.equal(
            credited[0].heros_info.heros.find((h) => h.guid === actor(persisted).guid).fight_favorability_exp,
            100,
        )
        assert.equal(credited[0].basic_info.gold, persisted.player.basic_info.gold)
        assert.deepEqual(persisted.player.sbag_infos.items, f.state().player.sbag_infos.items)
        assert.deepEqual(persisted.player.attr_infos.attrs, f.state().player.attr_infos.attrs)
        const once = wallet(),
            revision = f.state().combat.worldRewardRevision
        const replay = f.call('BattleInfoReduce', first)
        assert.equal(rewards(replay).length, 0)
        assert.ok(!replay.some((frame) => frame.id === 6602 || frame.id === 11880))
        assert.deepEqual(wallet(), once)
        assert.equal(f.state().combat.worldRewardRevision, revision)

        const petHit = hit(ids[1], pet),
            beforeSqlFailure = snapshot()
        f.store.db.exec(
            "CREATE TRIGGER normal_reward_fail BEFORE UPDATE ON players BEGIN SELECT RAISE(FAIL,'normal-reward-sql'); END",
        )
        try {
            assert.throws(() => f.call('BattleInfoReduce', petHit), /normal-reward-sql/)
            assert.deepEqual(snapshot(), beforeSqlFailure)
        } finally {
            f.store.db.exec('DROP TRIGGER normal_reward_fail')
        }
        assert.equal(
            rewards(f.call('BattleInfoReduce', petHit)).length,
            1,
            'a permanent owned pet final blow is credited',
        )
        assert.equal(dust(), start.dust + 8n)
        assert.equal(
            decode(f.call('KiboCatchProbability', { cardId: 1000001, objId: ids[0] }), 'CSProtoKiboCatchProbability')
                .probability,
            0,
            'a known dead member is not an aimable target while its group is still active',
        )
        const key = decode(
                f.call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }),
                'CSProtoCatchPetCard',
            ).catch_key,
            beforeDeadCatch = snapshot()
        assert.throws(
            () => f.call('CatchPet', { tar_id: ids[0], item_id: 1000001, catch_key: key }),
            (error) => error.code === ErrorCode.CannotCatch,
        )
        assert.deepEqual(snapshot(), beforeDeadCatch, 'a corpse cannot also award a capture outcome')
        const materialBeforeCapture = wallet().items,
            started = f.call('CatchPet', { tar_id: ids[2], item_id: 1000001, catch_key: key }),
            caught = decode(started, 'CSProtoCatchPet')
        assert.equal(caught.success, true)
        assert.equal(caught.rewards.src, 80)
        assert.equal(rewards(started).length, 0)
        assert(
            !started.some(
                (r) =>
                    r.id === 9103 &&
                    p
                        .decode(p.byId.get(r.id).rsp, r.payload)
                        .map_info?.objs?.some((row) => row.obj_id === objectId && row.active === false),
            ),
        )
        const playOver = () => f.call('CatchPetPlayOver', { tar_id: ids[2], day_weather: 1 })
        const paidCapture = snapshot()
        p.encode = (name, value) => {
            if (name === rewardSchema) throw Error('catch-presentation-codec')
            return encode(name, value)
        }
        assert.throws(playOver, /catch-presentation-codec/)
        assert.deepEqual(snapshot(), paidCapture)
        p.encode = encode
        const caughtFrames = playOver(),
            catchReward = rewards(caughtFrames)
        assert.equal(catchReward.length, 1)
        assert.equal(catchReward[0].reason, 1)
        assert.equal(catchReward[0].rewards.src, 79)
        assert.deepEqual(
            catchReward[0].rewards.rewards.filter((r) => r.itemtype === 3).map(fields),
            paid[0].rewards.rewards.filter((r) => r.itemtype === 3).map(fields),
        )
        assert.equal(catchReward[0].element_rewards.rewards[0].itemnum, 4)
        assert.deepEqual(
            wallet().items,
            materialBeforeCapture.map((n, i) => n + [2, 2, 1][i]),
        )
        assert.equal(carrier(f.state()).favor_val, 30)
        assert.equal(actor(f.state()).favorability_exp, 1)
        assert.equal(f.state().pets.find((p) => p.guid === caught.guid).favor_val, 0)
        assert.equal(dust(), start.dust + 12n)
        const cooling = f.state().worldEnemyRespawns.entries['100:' + objectId],
            currentGeneration = f.state().combat.enemyActivations[ids[0]].generation
        const rewardIndex = caughtFrames.findIndex((r) => r.id === p.byName.get('CSProtoFightReward').id),
            inactiveIndex = caughtFrames.findIndex(
                (r) =>
                    r.id === p.byName.get('CSProtoWorldMapSync').id &&
                    p
                        .decode(p.byId.get(r.id).rsp, r.payload)
                        .map_info?.objs?.some((obj) => obj.obj_id === objectId && obj.active === false),
            )
        assert(
            rewardIndex >= 0 && inactiveIndex > rewardIndex,
            'capture particles cache the actor before the map unit retires',
        )
        assert.deepEqual(
            caughtFrames.filter((r) => [10009, 10729, 9103, 10807, 11224].includes(r.id)).map((r) => r.id),
            [10009, 10729, 9103, 10807, 11224],
        )
        const finish = p.decode(p.byId.get(9103).rsp, caughtFrames[inactiveIndex].payload)
        assert.equal(finish.cmd, 4)
        assert.equal(finish.map_info.objs[0].complete, true)
        assert.equal(finish.map_info.objs[0].next_time, cooling.due)
        assert.equal(finish.map_info.objs[0].expand_data.random_battle_group.record_group_id, 5151)
        const afterCapture = wallet()
        assert(!playOver().some((r) => [10729, 9103, 10807].includes(r.id)))
        assert.equal(rewards(f.call('CatchPet', { tar_id: ids[2], item_id: 1000001, catch_key: key })).length, 0)
        assert.deepEqual(wallet(), afterCapture)
        now = cooling.due
        f.game.tick(f.session.id, f.session)
        f.call('TryCreateWorldObj', { objs: ids })
        assert(f.state().combat.enemyActivations[ids[0]].generation > currentGeneration)
        assert(
            !playOver().some((r) => [10009, 10729, 9103, 10807].includes(r.id)),
            'late callback must not retire a new life',
        )
        assert.equal(f.state().combat.enemyActivations[ids[0]].world_rewards, undefined)
        assert.equal(
            rewards(f.call('BattleInfoReduce', first)).length,
            0,
            'stamped old-life damage cannot grant a new reward',
        )
        assert.deepEqual(wallet(), afterCapture)
        const fresh = rewards(f.call('BattleInfoReduce', hit(ids[0])))
        assert.equal(fresh.length, 1, 'a real new-life kill receives its own configured reward')
        assert.equal(carrier(f.state()).favor_val, 40)
        assert.equal(dust(), start.dust + 16n)
        assert.equal(rewards(f.call('CatchPet', { tar_id: ids[2], item_id: 1000001, catch_key: key })).length, 0)
        // Cross the configured reset in the same session. Two deaths in one
        // request share the roster update, not the per-life reward or receipt.
        const hour = Number(f.tables.get('game').find((row) => row.title === 'DAILY_REFRESH_TIME').value)
        now = (favorDay(f.tables, now) + 1) * 86400 - (8 - hour) * 3600
        f.game.tick(f.session.id, f.session)
        assert.equal(actor(f.state()).fight_favorability_exp, 0)
        assert.equal(actor(f.state()).favorability_exp, 1)
        const remaining = ids.slice(1)
        const frames2 = f.call('BattleInfoReduce', {
            base_time: String(now * 1000),
            uint64_dic: [hero, ...remaining],
            battle_info: remaining.map((id, i) => ({
                hurt_info: {
                    from_id: '1',
                    tar_id: String(i + 2),
                    hp_change: -enemyDefinition(f.tables, f.state(), id).max_hp,
                    dmg_inc_id: damage++,
                },
            })),
        })
        assert.deepEqual(
            rewards(frames2).map((r) => r.obj_id),
            remaining,
        )
        assert.equal(frames2.filter((r) => r.id === 6517).length, 1)
        assert.equal(
            frames2.filter((r) => r.id === 9103 && p.decode(p.byId.get(9103).rsp, r.payload).cmd === 4).length,
            1,
        )
        assert.equal(actor(f.state()).fight_favorability_exp, 2)
        assert.equal(actor(f.state()).favorability_exp, 3)
        assert.equal(carrier(f.state()).daily_favor_count, 20)
        assert.equal(carrier(f.state()).favor_lv, 2)
        assert.equal(carrier(f.state()).favor_val, 10)
    } finally {
        p.encode = encode
        f.store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        assert.equal(path.dirname(directory), os.tmpdir())
        assert(path.basename(directory).startsWith('world-enemy-rewards-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
