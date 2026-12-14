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
        assert.deepEqual(paid[0].rewards.rewards.map(fields), [
            { itemtype: 3, itemid: 302025, itemnum: 2 },
            { itemtype: 3, itemid: 302024, itemnum: 2 },
            { itemtype: 3, itemid: 360005, itemnum: 1 },
        ])
        assert.deepEqual(paid[0].element_rewards.rewards.map(fields), [{ itemtype: 10, itemid: 706, itemnum: 4 }])
        assert.equal(paid[0].rewards.src, undefined, 'unknown source ID is omitted, not guessed')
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
        assert.deepEqual(persisted.player.sbag_infos.items, f.state().player.sbag_infos.items)
        assert.deepEqual(persisted.player.attr_infos.attrs, f.state().player.attr_infos.attrs)
        const once = wallet(),
            revision = f.state().combat.worldRewardRevision
        assert.equal(rewards(f.call('BattleInfoReduce', first)).length, 0)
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
            caughtFrames = f.call('CatchPet', { tar_id: ids[2], item_id: 1000001, catch_key: key }),
            caught = decode(caughtFrames, 'CSProtoCatchPet'),
            catchReward = rewards(caughtFrames)
        assert.equal(caught.success, true)
        assert.equal(catchReward.length, 1)
        assert.equal(catchReward[0].reason, 1)
        assert.deepEqual(catchReward[0].rewards.rewards, [])
        assert.equal(catchReward[0].element_rewards.rewards[0].itemnum, 4)
        assert.deepEqual(wallet().items, materialBeforeCapture)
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
        const afterCapture = wallet()
        assert.equal(rewards(f.call('CatchPet', { tar_id: ids[2], item_id: 1000001, catch_key: key })).length, 0)
        assert.deepEqual(wallet(), afterCapture)
        now = cooling.due
        f.game.tick(f.session.id, f.session)
        f.call('TryCreateWorldObj', { objs: ids })
        assert(f.state().combat.enemyActivations[ids[0]].generation > currentGeneration)
        assert.equal(f.state().combat.enemyActivations[ids[0]].world_rewards, undefined)
        assert.equal(
            rewards(f.call('BattleInfoReduce', first)).length,
            0,
            'stamped old-life damage cannot grant a new reward',
        )
        assert.deepEqual(wallet(), afterCapture)
        const fresh = rewards(f.call('BattleInfoReduce', hit(ids[0])))
        assert.equal(fresh.length, 1, 'a real new-life kill receives its own configured reward')
        assert.equal(dust(), start.dust + 16n)
        assert.equal(rewards(f.call('CatchPet', { tar_id: ids[2], item_id: 1000001, catch_key: key })).length, 0)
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
