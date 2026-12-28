import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { createRebornDoorRuntime } from '../src/reborn-door-runtime.js'
import policy from '../configs/reborn-door-policy.json' with { type: 'json' }
import { enemyDefinition } from '../src/enemy-state.js'
import { ErrorCode } from '../src/error-codes.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activeFormationManager } from '../src/trial-actors.js'
import { savedRow } from './helpers/committed-player.js'
import catchPolicy from '../configs/pet-catch-policy.json' with { type: 'json' }
import { catchBirthSource } from '../src/pet-catch-birth.js'

test('wild birth uses actor level for the builder and city tier for the gene pool', () => {
    const tables = new Tables(configuration().tables)
    const state = { world: { map_id: 100 }, worldDifficulties: { 100: { difficulty: 2 } } }
    const target = { id: String((3n << 56n) | 200940n), enemy: { config_id: 300032, level: 31 } }
    assert.equal(catchPolicy.birthBands.world, true)
    const model = catchBirthSource(tables, state, target, null, catchPolicy.birthBands)
    assert.equal(model.wildBuilder, 1004)
    assert.equal(model.ruleId, 1004)
    assert.deepEqual(model.poolIds, [1001])
    assert.equal(catchBirthSource(tables, state, target, null, { world: false }).ruleId, 1002)
    assert.equal(catchBirthSource(tables, state, target, { builderRule: 1001 }, { world: true }).ruleId, 1001)
})

test('approved reborn runtime accepts entry, persists vitals, refreshes online and settles death or capture rewards once', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        directory = mkdtempSync(join(tmpdir(), 'reborn-door-candidate-')),
        filename = join(directory, 'candidate.sqlite'),
        runtime = createRebornDoorRuntime(tables)
    let now = 1800000000,
        store = new Store(filename),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0, rebornDoorRuntime: runtime })
    let sequence = 0
    const call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: ++sequence,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        decode = (packets, name) => {
            const entry = protocol.byName.get(name),
                packet = packets.find((row) => row.id === entry.id)
            assert(packet, name)
            return protocol.decode(entry.rsp, packet.payload)
        },
        point = (raw) =>
            Object.fromEntries(
                String(raw)
                    .split('|')
                    .map((value, i) => [['x', 'y', 'z'][i], Math.round(Number(value) * 100)]),
            )
    try {
        call('EnterGame', { open_id: 'reborn-door-entry' })
        store.transact(session.id, 0, (saved) => {
            // Independent overworld checkpoint; no full chapter replay or
            // claim that this synthetic prerequisite verifies main quests.
            saved.tasks = []
            saved.taskRecords = tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1 }))
        })
        const outside = call('EnterWorldMap', { map_id: 100, point_id: 10045 }),
            marks = decode(outside, 'CSProtoWorldMapMarkListSync'),
            selection =
                runtime.engine.active(state()) ??
                Object.values(state().rebornDoors.cycles[state().rebornDoors.current].doors)[0],
            selected = selection.door ?? selection,
            portal = runtime.engine.model().portals.get(selected.portalKey)
        assert.equal(marks.active_door_scene.length, portal.group.rebornQuantity)
        assert(
            decode(outside, 'CSProtoWorldMapSync').map_info.objs.some(
                (row) => row.obj_id === portal.row.id && row.complete === true && row.active === true,
            ),
        )
        const doorGuid = ((26n << 56n) | BigInt(portal.row.id)).toString()
        assert.equal(
            decode(call('TryCreateWorldObj', { objs: [doorGuid] }), 'SCProtoObjAppearNtf').obj.obj_type,
            26,
            'An activation is not hidden as an ordinary completed puzzle',
        )
        const before = state()
        assert.throws(
            () => call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id }),
            (error) => error.code === ErrorCode.InteractDistanceTooFar,
        )
        assert.deepEqual(state(), before)
        store.transact(session.id, 0, (saved) => {
            saved.world.pos = point(portal.row.position)
        })
        const entered = call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id }),
            current = runtime.engine.active(state()),
            map = decode(entered, 'CSProtoWorldMapSync'),
            container = map.map_info.objs.find((row) => row.obj_id === current.identity.objectId),
            monster = container.expand_data.battle_group.monsters[0]
        assert.equal(container.expand_data.dynamic_obj.source_type, 3)
        assert.equal(container.expand_data.dynamic_obj.spawner_id, current.door.spawnerId)
        assert.equal(container.expand_data.dynamic_obj.expand_id, current.door.groupId)
        assert.equal(monster.enemy_pack, current.door.packIds[0])
        assert(monster.hp > 0 && monster.level > 1)
        assert.equal(enemyDefinition(tables, state(), monster.uid).pack_id, monster.enemy_pack)
        assert.equal(decode(call('TryCreateWorldObj', { objs: [monster.uid] }), 'SCProtoObjAppearNtf').obj.obj_type, 3)
        const wrongClass = ((26n << 56n) | BigInt(current.identity.objectId)).toString()
        assert.throws(
            () => call('TryCreateWorldObj', { objs: [wrongClass] }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        store.transact(session.id, 0, (saved) => {
            saved.world.pos = point(portal.exitObject.position)
        })
        call('EnterWorldMap', { map_id: portal.exit.cityId, point_id: portal.exit.id })
        assert.equal(state().world.map_id, portal.row.cityId)
        assert.equal(runtime.engine.active(state()), null)
        assert.equal(state().worldObjects[`${portal.entry.cityId}:${current.identity.objectId}`].active, false)
        assert.equal(
            state().worldObjects[`${portal.entry.cityId}:${current.identity.objectId}`].expand_data.battle_group
                .world_indexes.length,
            0,
        )
        assert.equal(state().rebornDoors.cycles[state().rebornDoors.current].doors[portal.key].status, 'available')

        // Continue the same lifecycle from the proved return: no whole-story replay.
        const enter = () => {
                store.transact(session.id, now, (saved) => {
                    saved.world.pos = point(portal.row.position)
                })
                const frames = call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id })
                call('MapLoadFinish')
                return decode(frames, 'CSProtoWorldMapSync').map_info.objs.find(
                    (row) => row.obj_id === runtime.engine.active(state()).identity.objectId,
                ).expand_data.battle_group.monsters[0]
            },
            reopen = () => {
                store.close()
                store = new Store(filename)
                session = {}
                game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0, rebornDoorRuntime: runtime })
                return call('EnterGame', { open_id: 'reborn-door-entry' })
            },
            exit = () => {
                store.transact(session.id, now, (saved) => {
                    saved.world.pos = point(portal.exitObject.position)
                })
                return call('EnterWorldMap', { map_id: portal.exit.cityId, point_id: portal.exit.id })
            }
        const target = enter(),
            identity = runtime.engine.active(state()).identity,
            oldCycle = identity.cycle,
            oldLevel = target.level,
            hero = activeFormationManager(state()).groups.find(
                (group) => group.id === activeFormationManager(state()).cur_group,
            ).control
        assert(hero && hero !== '0')
        let stamp = BigInt(now) * 1000n,
            index = 0
        const report = (delta, damageIndex = ++index) => {
            stamp = stamp + 1n > BigInt(now) * 1000n ? stamp + 1n : BigInt(now) * 1000n + 1n
            return call('BattleInfoReduce', {
                base_time: String(stamp),
                uint64_dic: [hero, target.uid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: delta, dmg_inc_id: damageIndex } }],
            })
        }
        call('ObjHatredIncSync', {
            inc: true,
            info: { id: target.uid, target_obj_ids: [], player_obj_ids: [session.id] },
        })
        report(-1)
        const hurtHp = state().combat.entities[target.uid].hp,
            savedGroup = () =>
                state().worldObjects[`${portal.entry.cityId}:${identity.objectId}`].expand_data.battle_group
        assert.equal(hurtHp, target.hp - 1)
        assert.equal(savedGroup().monsters[0].hp, hurtHp)
        const login = reopen()
        assert(
            decode(login, 'CSProtoWorldMapMarkListSync').active_door_scene.some(
                (row) => row.door_obj_id === portal.row.id,
            ),
        )
        call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id })
        call('MapLoadFinish')
        assert.equal(runtime.engine.active(state()).identity.objectId, identity.objectId)
        assert.equal(state().combat.entities[target.uid].hp, hurtHp, 'actual SQLite reopen preserves injured instance')

        now = state().rebornDoors.cycles[oldCycle].until + 1
        store.transact(session.id, now, (saved) => {
            saved.worldDifficulties ??= {}
            saved.worldDifficulties[portal.row.cityId] = {
                ...saved.worldDifficulties[portal.row.cityId],
                difficulty: 2,
            }
        })
        const refreshed = game.tick(session.id, session)
        assert(
            decode(refreshed, 'CSProtoWorldMapMarkListSync').active_door_scene.length > 0,
            'the existing tick publishes the new cycle without reconnect',
        )
        assert(
            !game
                .tick(session.id, session)
                .some((packet) => packet.id === protocol.byName.get('CSProtoWorldMapMarkListSync').id),
            'no repeated door push before the next boundary',
        )
        reopen()
        call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id })
        call('MapLoadFinish')
        const currentCycle = state().rebornDoors.current
        assert.notEqual(currentCycle, oldCycle)
        assert.equal(
            state().rebornDoors.cycles[currentCycle].doors[portal.key].worldLevel,
            2,
            'cycle selection resolves parent map while inside',
        )
        assert.equal(runtime.engine.active(state()).door.worldLevel, 1, 'entered instance retains old difficulty')
        assert.equal(enemyDefinition(tables, state(), target.uid).level, oldLevel)
        const levelBounds = tables
                .get('game')
                .find((row) => row.title === 'ENEMY_LEVEL_STEP')
                .value.split('|')
                .map(Number),
            levelIndex = levelBounds.findIndex((value) => oldLevel <= value),
            levelToken = tables.find('enemy_pack', target.enemy_pack).levelStepDrop.split('|')[levelIndex],
            [levelType, levelDrop, levelQuantity] = levelToken.split('#').map(Number),
            levelRows = tables.get('drop').filter((row) => row.dropId === levelDrop),
            elementId = levelRows[0].itemId,
            elementLimit = tables.find('currency', elementId).holdLimit,
            elementCount = (saved) =>
                BigInt(saved.player.attr_infos.attrs.find((row) => row.attr_id === elementId)?.attr_val ?? '0')
        assert.equal(levelType, 27)
        assert(
            levelRows.length &&
                levelRows.every(
                    (row) => row.type === 10 && row.itemId === elementId && row.minValue === 1 && row.maxValue === 1,
                ),
        )
        assert(levelQuantity > 10 && elementLimit > 10)
        // Only shorten health, never fabricate the accepted death/terminal proof.
        store.transact(session.id, now, (saved) => {
            const actor = saved.combat.entities[target.uid]
            actor.hp = enemyDefinition(tables, saved, target.uid).hp_phases?.at(-1) ?? actor.max_hp
            actor.alive_state = 0
            saved.player.attr_infos.attrs = saved.player.attr_infos.attrs.filter((row) => row.attr_id !== elementId)
            saved.player.attr_infos.attrs.push({ attr_id: elementId, attr_val: String(elementLimit - 10) })
        })
        call('ObjHatredIncSync', {
            inc: true,
            info: { id: target.uid, target_obj_ids: [], player_obj_ids: [session.id] },
        })
        const beforeKill = state(),
            dropIds = tables.find('enemy_pack', target.enemy_pack).dropId.split('|').map(Number),
            dropRows = tables.get('drop').filter((row) => dropIds.includes(row.dropId)),
            expectedRewards = dropRows.map((row) => ({
                itemtype: row.type,
                itemid: row.itemId,
                itemnum: row.minValue,
            })),
            materialCount = (saved, id) =>
                saved.player.sbag_infos.items
                    .filter((item) => item.itemid === id && item.itemtype === 3)
                    .reduce((sum, item) => sum + item.itemnum, 0),
            sql = () => savedRow(store, session.id),
            beforeSql = sql(),
            pending = store.pending.get(session.id),
            encode = protocol.encode,
            markSchema = protocol.byName.get('CSProtoWorldMapMarkListSync').rsp
        let intercepted = false
        assert(
            dropRows.length > 0 &&
                dropRows.every((row) => row.type === 3 && row.weight === 100 && row.minValue === row.maxValue),
        )
        assert.equal(
            new Set(dropRows.map((row) => `${row.dropId}:${row.dropGroupId}`)).size,
            dropRows.length,
            'this one actual table outcome has one fixed row per group',
        )
        protocol.encode = function (type, value, ...args) {
            if (type === markSchema) {
                intercepted = true
                throw Error('reborn-settlement-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        const killIndex = ++index
        assert.throws(() => report(-2147483647, killIndex), /reborn-settlement-codec/)
        protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), beforeKill)
        assert.deepEqual(sql(), beforeSql)
        assert.strictEqual(store.pending.get(session.id), pending)
        const killFrames = report(-2147483647, killIndex),
            killReward = decode(killFrames, 'CSProtoFightReward')
        assert.equal(killReward.obj_id, target.uid)
        assert.equal(killReward.reason, 0)
        assert.deepEqual(
            killReward.rewards.rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            expectedRewards,
        )
        assert.equal(killReward.rewards.src, undefined, 'unknown official source is omitted, never invented')
        assert.deepEqual(
            killReward.element_rewards.rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            [{ itemtype: 10, itemid: elementId, itemnum: 10 }],
        )
        assert.equal(elementCount(state()), BigInt(elementLimit))
        assert.equal(elementCount(JSON.parse(sql().state)), BigInt(elementLimit))
        const levelReceipt = runtime.engine.active(state()).door.killRewards[target.uid].levelRewards
        assert.equal(levelReceipt.index, levelIndex)
        assert.equal(levelReceipt.upperBound, levelBounds[levelIndex])
        assert.equal(levelReceipt.token, levelToken)
        assert.equal(levelReceipt.requested[0].itemnum, levelQuantity)
        assert.equal(levelReceipt.granted[0].itemnum, 10)
        assert(
            killFrames.findIndex((packet) => packet.id === protocol.byName.get('CSProtoFightReward').id) <
                killFrames.findIndex((packet) => packet.id === protocol.byName.get('CSProtoWorldMapSync').id),
            'reward presentation is issued before terminal object retirement',
        )
        const bagSync = decode(killFrames, 'CSProtoSyncPlayerData').sbag_infos
        assert(bagSync, 'the client receives actual material inventory synchronization')
        for (const item of expectedRewards) {
            const expected = materialCount(beforeKill, item.itemid) + item.itemnum
            assert.equal(materialCount(state(), item.itemid), expected)
            assert.equal(
                materialCount(JSON.parse(sql().state), item.itemid),
                expected,
                'loot is durable in the same accepted transaction',
            )
            assert.equal(bagSync.items.find((row) => row.itemid === item.itemid).itemnum, expected)
        }
        assert.equal(state().rebornDoors.lootRevision, 1)
        assert.deepEqual(runtime.engine.active(state()).door.killRewards[target.uid].dropIds, dropIds)
        assert.deepEqual(runtime.engine.active(state()).door.killRewards[target.uid].rewards, expectedRewards)
        assert.equal(runtime.engine.active(state()).door.status, 'defeated')
        assert.equal(state().rebornDoors.settlementRevision, 1)
        assert.equal(JSON.parse(sql().state).rebornDoors.settlementRevision, 1)
        assert.equal(savedGroup().world_indexes.length, 0)
        const duplicateFrames = report(-2147483647, killIndex)
        assert(!duplicateFrames.some((packet) => packet.id === protocol.byName.get('CSProtoFightReward').id))
        assert.equal(state().rebornDoors.lootRevision, 1)
        assert.equal(state().rebornDoors.settlementRevision, 1, 'duplicate damage does not settle twice')
        assert.equal(elementCount(state()), BigInt(elementLimit))
        reopen()
        call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id })
        call('MapLoadFinish')
        assert.equal(runtime.engine.active(state()).door.status, 'defeated')
        assert.equal(state().combat.entities[target.uid].hp, 0, 'cold reopen must not resurrect settled enemies')
        assert.deepEqual(savedGroup().world_indexes, [])
        assert.equal(
            elementCount(state()),
            BigInt(elementLimit),
            'cold reopen does not credit elemental currency twice',
        )
        const originalFind = tables.find
        try {
            // Historical drop provenance must not act as a future-table lock.
            // Only this read-only test facade changes; no external table write.
            tables.find = function (table, id) {
                const row = originalFind.call(this, table, id)
                return table === 'enemy_pack' && id === target.enemy_pack ? { ...row, dropId: '99' } : row
            }
            assert.deepEqual(runtime.engine.active(state()).door.killRewards[target.uid].dropIds, dropIds)
        } finally {
            tables.find = originalFind
        }
        for (const item of expectedRewards)
            assert.equal(materialCount(state(), item.itemid), materialCount(beforeKill, item.itemid) + item.itemnum)
        exit()
        assert.equal(state().rebornDoors.cycles[oldCycle], undefined)
        assert.equal(state().rebornDoors.cycles[currentCycle].doors[portal.key].status, 'available')

        const caughtTarget = enter()
        assert.notEqual(caughtTarget.uid, target.uid)
        assert.equal(runtime.engine.active(state()).door.worldLevel, 2)
        store.transact(session.id, now, (saved) => {
            saved.player.sbag_infos.items.push({ itemid: 1000001, itemnum: 1, itemtype: 3, guid: '600001' })
            saved.player.attr_infos.attrs.find((row) => row.attr_id === elementId).attr_val = '0'
        })
        call('GetCatchPetInfo', { tar_id: [caughtTarget.uid], day_weather: 2, reason: 1 })
        const targetSource = { id: caughtTarget.uid, enemy: enemyDefinition(tables, state(), caughtTarget.uid) }
        assert.equal(catchPolicy.birthBands.door, true)
        const model = catchBirthSource(tables, state(), targetSource, null, catchPolicy.birthBands)
        assert.equal(model.source.difficulty, 2)
        assert.equal(model.source.door_map_id, portal.row.cityId)
        assert.equal(model.ruleId, 1103)
        assert.deepEqual(model.poolIds, [1001])
        call('GetCatchPetInfo', { tar_id: [caughtTarget.uid], day_weather: 2, reason: 2 })
        const preview = state().petCatchPreviews[caughtTarget.uid]
        assert.equal(preview.gene_source.difficulty, 2)
        assert.equal(preview.gene_source.band_id, model.source.band_id)
        assert.equal(preview.gene_source.enemy_level, targetSource.enemy.level)
        assert.deepEqual(preview.gene_source.pool_ids, model.poolIds)
        assert.equal(
            preview.gene_source.rule_id,
            catchPolicy.birthBands.door
                ? model.ruleId
                : Number(tables.get('game').find((r) => r.title === 'PET_WILD_DNA_POOL').value),
        )
        const card = decode(
                call('CatchPetCard', { item_id: 1000001, is_create: true, client_param: '1' }),
                'CSProtoCatchPetCard',
            ),
            catchRequest = { tar_id: caughtTarget.uid, item_id: 1000001, catch_key: card.catch_key, day_weather: 2 },
            petCount = state().pets.length
        const beforeCatch = state(),
            beforeCatchSql = sql(),
            beforeCatchPending = store.pending.get(session.id),
            rewardSchema = protocol.byName.get('CSProtoFightReward').rsp
        let catchIntercepted = false
        protocol.encode = function (type, value, ...args) {
            if (type === rewardSchema && value.reason === 1) {
                catchIntercepted = true
                throw Error('reborn-catch-currency-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => call('CatchPet', catchRequest), /reborn-catch-currency-codec/)
        protocol.encode = encode
        assert(catchIntercepted)
        assert.deepEqual(state(), beforeCatch)
        assert.deepEqual(sql(), beforeCatchSql)
        assert.strictEqual(store.pending.get(session.id), beforeCatchPending)
        const catchFrames = call('CatchPet', catchRequest),
            catchResult = decode(catchFrames, 'CSProtoCatchPet')
        const catchReward = decode(catchFrames, 'CSProtoFightReward'),
            captureIndex = levelBounds.findIndex((value) => caughtTarget.level <= value),
            captureQuantity = Number(
                tables.find('enemy_pack', caughtTarget.enemy_pack).levelStepDrop.split('|')[captureIndex].split('#')[2],
            )
        assert.equal(catchReward.reason, 1)
        assert.equal(catchReward.obj_id, caughtTarget.uid)
        assert.deepEqual(catchReward.rewards.rewards, [], 'capture does not also award kill materials')
        assert.equal(catchReward.element_rewards.rewards[0].itemnum, captureQuantity)
        assert.equal(state().rebornDoors.lootRevision, 2)
        assert.equal(elementCount(state()), BigInt(captureQuantity))
        assert.equal(elementCount(JSON.parse(sql().state)), BigInt(captureQuantity))
        for (const item of expectedRewards)
            assert.equal(materialCount(state(), item.itemid), materialCount(beforeCatch, item.itemid))
        assert.equal(catchResult.success, true)
        assert.equal(state().pets.length, petCount + 1)
        assert.deepEqual(state().pets.find((p) => p.guid === catchResult.guid).gene_infos, preview.profile.gene_infos)
        assert.equal(elementCount(state()), BigInt(captureQuantity), 'replayed capture does not grant currency twice')
        assert(runtime.engine.active(state()).door.captureRewards[caughtTarget.uid])
        assert.equal(runtime.engine.active(state()).door.status, 'captured')
        assert.equal(state().rebornDoors.settlementRevision, 2)
        assert.equal(decode(call('CatchPet', catchRequest), 'CSProtoCatchPet').guid, catchResult.guid)
        assert.equal(state().pets.length, petCount + 1)
        exit()
        assert.throws(
            () => enter(),
            (error) => error.code === ErrorCode.PointInvalid,
        )
        const finalLogin = reopen()
        assert(decode(finalLogin, 'CSProtoWorldMapMarkListSync').del_active_door_scene_list.includes(portal.row.id))
        assert.equal(state().rebornDoors.cycles[currentCycle].doors[portal.key].status, 'captured')
    } finally {
        store.close()
        rmSync(directory, { recursive: true, force: true })
    }
})
