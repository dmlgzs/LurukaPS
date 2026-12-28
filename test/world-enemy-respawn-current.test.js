import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { currentCaptureResult } from '../src/pet-capture-scope.js'
import { worldEnemyRespawnSource } from '../src/world-enemy-respawn-state.js'
import { grantRewards } from '../src/rewards.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { savedRow } from './helpers/committed-player.js'

test('current ordinary fixed and random groups schedule only the last real retirement, rebirth once from table time and preserve replay, damage and rollback boundaries', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'world-enemy-rebirth-')),
        filename = path.join(directory, 'private.sqlite'),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        world = new WorldObjectCatalog(tables),
        map = 100,
        randomId = 4500033,
        uid = (objectId, slot = 0) => ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(objectId)).toString()
    let now = 1800000000,
        store,
        game,
        session,
        sequence,
        damage = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, request) })
    }
    const open = () => {
        store = new Store(filename)
        game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 })
        session = {}
        sequence = 1
        call('EnterGame', { open_id: 'current-world-enemy-rebirth' })
    }
    const state = () => store.load(session.id).state
    const decode = (packets, name) => {
        const entry = protocol.byName.get(name),
            found = packets.find((p) => p.id === entry.id)
        assert(found, name + ' missing')
        return protocol.decode(entry.rsp, found.payload)
    }
    const timer = (id) => state().worldEnemyRespawns?.entries?.[map + ':' + id]
    const generation = (id) => state().combat.enemyActivations[uid(id)].generation
    const snapshot = () => ({
        state: structuredClone(state()),
        pending: structuredClone([...store.pending]),
        sql: savedRow(store, session.id),
        cache: structuredClone(session.syncCache),
    })
    const assets = () =>
        structuredClone({
            bag: state().player.sbag_infos,
            money: {
                gold: state().player.basic_info.gold,
                diamond: state().player.basic_info.diamond,
                attrs: state().player.attr_infos.attrs,
            },
            pets: state().pets.map((p) => p.guid),
        })
    let hero
    const move = (id) =>
        call('StateUpdate', {
            move_msg: { map_id: map, move: [{ uuid: hero, info: { pos: world.object(map, id).pos, angle: 0 } }] },
        })
    const hit = (ids, amount) => ({
        base_time: String(now * 1000),
        uint64_dic: [hero, ...ids],
        battle_info: ids.flatMap((id, index) => {
            const definition = enemyDefinition(tables, state(), id)
            return Array.from({ length: amount ? 1 : (definition.hp_phases?.length ?? 1) }, () => ({
                hurt_info: {
                    from_id: '1',
                    tar_id: String(index + 2),
                    hp_change: -(amount ?? definition.max_hp),
                    dmg_inc_id: damage++,
                    verify_info: { op_time: '0' },
                },
            }))
        }),
    })
    const lifeHp = (packets, id) =>
        packets
            .filter((p) => p.id === protocol.byName.get('CSProtoObjBattleInfoSync').id)
            .flatMap((p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload).infos)
            .filter((r) => r.uuid === id)
            .at(-1)?.hp
    try {
        open()
        store.transact(session.id, now, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            fundCurrentCombatActors(tables, s)
        })
        call('EnterWorldMap', { map_id: map, point_id: 10045 })
        call('MapLoadFinish')
        const manager = state().player.group_mgrs.find((m) => m.type === 1)
        hero = manager.groups.find((g) => g.id === manager.cur_group).control
        const random = worldEnemyRespawnSource(tables, state(), map, randomId),
            originalRandomGeneration = generation(randomId),
            oldHabitatGeneration = state().worldObjects['100:' + randomId].claims.random_habitat.generation
        assert(random && random.packIds.length === 3)
        assert.equal(random.rule.seconds, Number(random.spawner.spawnerReborn.split('|')[1]))
        move(randomId)
        call('TryCreateWorldObj', { objs: random.members })
        call('GetCatchPetInfo', { tar_id: [random.members[0]], day_weather: state().world.weather })
        assert(state().petCatchPreviews?.[random.members[0]], 'the real preview request established a specimen')
        const firstKill = hit(random.members.slice(0, 2))
        call('BattleInfoReduce', firstKill)
        assert.equal(timer(randomId), undefined, 'partial retirement cannot start a whole-group timer')
        store.transact(session.id, now, (s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 1000001, itemnum: 1 }]))
        const key = decode(
            call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }),
            'CSProtoCatchPetCard',
        ).catch_key
        const beforeCapture = snapshot(),
            encode = protocol.encode.bind(protocol),
            mapRsp = protocol.byName.get('CSProtoWorldMapSync').rsp
        protocol.encode = (name, value) => {
            if (name === protocol.byId.get(10714).rsp) throw Error('catch-result-codec')
            return encode(name, value)
        }
        assert.throws(
            () => call('CatchPet', { tar_id: random.members[2], item_id: 1000001, catch_key: key }),
            /catch-result-codec/,
        )
        assert.deepEqual(snapshot(), beforeCapture)
        protocol.encode = encode
        const result = decode(
            call('CatchPet', { tar_id: random.members[2], item_id: 1000001, catch_key: key }),
            'CSProtoCatchPet',
        )
        assert.equal(result.success, true)
        const beforeFinish = snapshot()
        protocol.encode = (name, value) => {
            if (name === mapRsp && value.map_info?.objs?.some((r) => r.obj_id === randomId && r.active === false))
                throw Error('retirement-publish-codec')
            return encode(name, value)
        }
        const finish = () => call('CatchPetPlayOver', { tar_id: random.members[2] })
        assert.throws(finish, /retirement-publish-codec/)
        assert.deepEqual(snapshot(), beforeFinish)
        protocol.encode = encode
        assert.equal(decode(finish(), 'CSProtoWorldMapSync').cmd, 4)
        const acquiredGenes = structuredClone(state().pets.find((p) => p.guid === result.guid).gene_infos)
        assert(
            state().petCatchPreviews?.[random.members[0]],
            'death preserves the viewed specimen until its life expires',
        )
        assert.equal(timer(randomId).due, now + random.rule.seconds)
        const randomDue = timer(randomId).due,
            timerBeforeReplay = structuredClone(timer(randomId))
        call('BattleInfoReduce', firstKill)
        assert.equal(
            decode(call('CatchPet', { tar_id: random.members[2], item_id: 1000001, catch_key: key }), 'CSProtoCatchPet')
                .guid,
            result.guid,
        )
        assert.deepEqual(timer(randomId), timerBeforeReplay)
        assert.deepEqual(
            decode(call('TryCreateWorldObj', { objs: random.members }), 'CSProtoTryCreateWorldObj').objs,
            [],
        )
        let frozenAssets = assets()

        now += 30
        const fixed = tables
            .get('worldmap_100')
            .filter((r) => tables.find('world_spawner', r.spawnerId)?.objectType === 50)
            .map((r) => worldEnemyRespawnSource(tables, state(), map, r.id))
            .find((s) => s && s.members.every((id) => enemyDefinition(tables, state(), id)?.max_hp > 1))
        assert(fixed, 'a current ordinary fixed timed source is required')
        move(fixed.row.id)
        call('TryCreateWorldObj', { objs: fixed.members })
        const fixedGeneration = generation(fixed.row.id)
        call('BattleInfoReduce', hit([fixed.members[0]], 1))
        const firstLifeHp = state().combat.entities[fixed.members[0]].hp
        call('EnterWorldMap', { map_id: map, point_id: 10045 })
        call('MapLoadFinish')
        move(fixed.row.id)
        const returned = call('TryCreateWorldObj', { objs: fixed.members })
        assert.equal(generation(fixed.row.id), fixedGeneration, 'scene reentry alone is not a timed group new life')
        assert.equal(lifeHp(returned, fixed.members[0]), firstLifeHp)
        assert.deepEqual(assets(), frozenAssets, 'movement, partial damage and reentry are not reward events')
        const completed = call('BattleInfoReduce', hit(fixed.members))
        const updates = completed.filter((p) => p.id === 9103).map((p) => protocol.decode(mapRsp, p.payload))
        assert.deepEqual(
            updates.flatMap((data) => data.map_info.objs).map((o) => o.obj_id),
            [fixed.row.id],
            'unrelated cooling group is not republished',
        )
        assert.equal(updates[0].cmd, 4)
        assert.equal(updates[0].map_info.objs[0].expand_data.battle_group.monsters.length, fixed.members.length)
        frozenAssets = assets() // new accepted kills may now grant configured rewards
        assert.equal(timer(fixed.row.id).due, now + fixed.rule.seconds)
        const fixedDue = timer(fixed.row.id).due
        assert.deepEqual(new Set(state().worldEnemyRespawns.by_map[map]), new Set([randomId, fixed.row.id]))
        const persisted = JSON.parse(savedRow(store, session.id).state)
        assert.equal(
            persisted.worldEnemyRespawns.entries[map + ':' + fixed.row.id].due,
            fixedDue,
            'the new clock is durable without forcing every combat packet to disk',
        )
        assert(fixedDue > randomDue)
        now = randomDue - 1
        game.tick(session.id, session)
        assert.equal(generation(randomId), originalRandomGeneration)
        assert.deepEqual(assets(), frozenAssets)
        now = randomDue
        const beforeTick = snapshot()
        protocol.encode = (name, value) => {
            if (name === mapRsp && value.map_info?.objs?.some((r) => r.obj_id === randomId && r.active === true))
                throw Error('rebirth-publish-codec')
            return encode(name, value)
        }
        assert.throws(() => game.tick(session.id, session), /rebirth-publish-codec/)
        assert.deepEqual(snapshot(), beforeTick)
        protocol.encode = encode
        const reborn = game.tick(session.id, session)
        assert.equal(timer(randomId), undefined)
        assert.deepEqual(state().worldEnemyRespawns.by_map[map], [fixed.row.id])
        assert(generation(randomId) > originalRandomGeneration)
        assert.equal(state().worldObjects['100:' + randomId].expand_data.random_battle_group.record_group_id, 5151)
        assert.equal(
            state().worldObjects['100:' + randomId].claims.random_habitat.generation,
            oldHabitatGeneration + 1,
            'same group ID can have a proven new life',
        )
        assert.equal(currentCaptureResult(state(), random.members[2]), null)
        assert.equal(
            state().petCatchPreviews?.[random.members[0]],
            undefined,
            'a proven new life must expire the old preview even in guaranteed-success mode',
        )
        assert.deepEqual(state().pets.find((p) => p.guid === result.guid).gene_infos, acquiredGenes)
        assert.equal(generation(fixed.row.id), fixedGeneration)
        assert.equal(state().combat.entities[fixed.members[0]].hp, 0)
        assert(
            !reborn.some((p) => p.id === protocol.byName.get('CSProtoSceneModeChange').id),
            'object rebirth is not a scene-mode replay',
        )
        assert(lifeHp(call('TryCreateWorldObj', { objs: random.members }), random.members[0]) > 0)
        assert.equal(
            decode(call('CatchPet', { tar_id: random.members[2], item_id: 1000001, catch_key: key }), 'CSProtoCatchPet')
                .guid,
            result.guid,
        )
        assert.deepEqual(assets(), frozenAssets)
        move(randomId)
        call('BattleInfoReduce', hit([random.members[0]], 1))
        const partialHp = state().combat.entities[random.members[0]].hp
        now = fixedDue
        game.tick(session.id, session)
        assert.equal(timer(fixed.row.id), undefined)
        assert.equal(state().worldEnemyRespawns.by_map[map], undefined)
        assert(generation(fixed.row.id) > fixedGeneration)
        assert.equal(
            state().combat.entities[random.members[0]].hp,
            partialHp,
            'another birth cannot heal this live member',
        )

        move(fixed.row.id)
        call('TryCreateWorldObj', { objs: fixed.members })
        now++
        call('BattleInfoReduce', hit(fixed.members))
        assert(timer(fixed.row.id))
        frozenAssets = assets()
        const secondGeneration = generation(fixed.row.id)
        store.close()
        store = undefined
        now += fixed.rule.seconds * 3
        open()
        call('EnterWorldMap', { map_id: map, point_id: 10045 })
        call('MapLoadFinish')
        assert.equal(timer(fixed.row.id), undefined)
        const recovered = generation(fixed.row.id)
        assert(recovered > secondGeneration)
        game.tick(session.id, session)
        assert.equal(generation(fixed.row.id), recovered, 'offline elapsed time cannot manufacture multiple lives')
        assert.deepEqual(assets(), frozenAssets)
        store.transact(session.id, now, (s) => {
            // A historical corpse checkpoint is deliberately not a new kill.
            for (const id of fixed.members)
                s.combat.entities[id] = { uuid: id, ...enemyDefinition(tables, s, id), hp: 0, alive_state: 1 }
        })
        call('ClientQueryObjInfo', { obj_id: [fixed.row.id] })
        assert.equal(timer(fixed.row.id), undefined, 'reading old corpses cannot backfill a retirement clock')
    } finally {
        store?.close()
        assert.equal(path.dirname(directory), os.tmpdir())
        assert(path.basename(directory).startsWith('world-enemy-rebirth-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
