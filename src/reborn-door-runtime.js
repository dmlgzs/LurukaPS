import { createRebornDoorState } from './reborn-door-state.js'
import { worldView, putWorld, hasWorldDraft } from './world-object-draft.js'
import { combatState } from './combat-state.js'
import { activateCombatGroup } from './combat-enemy-lifecycle.js'
import { enemyDefinition } from './enemy-state.js'
import { selectedWorldDifficulty } from './world-difficulty-catalogue.js'
import { requireWorldInteractionRange } from './world-interaction-range.js'
import { playerIsInBattle } from './player-battle-state.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { grantRebornDoorKillRewards, grantRebornDoorCaptureRewards } from './reborn-door-rewards.js'
import { readDraftField } from './dirty-rows.js'

const position = (raw) => {
    const values = String(raw).split('|').map(Number)
    ensure(values.length === 3 && values.every(Number.isFinite), 'Invalid reborn spawn position', ErrorCode.GameConfig)
    return { x: Math.round(values[0] * 100), y: Math.round(values[1] * 100), z: Math.round(values[2] * 100) }
}
export function createRebornDoorRuntime(tables, policy, options) {
    const engine = createRebornDoorState(tables, policy, options)
    const due = (state, now) =>
        engine.enabled &&
        !state.sharedTeamRun &&
        (!state.rebornDoors || now >= (state.rebornDoors.cycles?.[state.rebornDoors.current]?.until ?? 0))
    function prepare(c) {
        if (!engine.enabled || c.state.sharedTeamRun) return false
        return engine.prepare(
            c.state,
            c.now,
            (portal) => selectedWorldDifficulty(tables, c.state, portal.row.cityId),
            c.randomInt,
        )
    }
    function publishedDoor(state, portal) {
        if (!engine.enabled || !state.rebornDoors) return null
        const ledger = state.rebornDoors,
            active = ledger.active?.portalKey === portal.key ? ledger.active : null,
            cycle = active?.cycle ?? ledger.current,
            door = ledger.cycles[cycle]?.doors[portal.key]
        return door && (!['defeated', 'captured'].includes(door.status) || active) ? door : null
    }
    // Match current MapStore.GetActiveDoorSceneBySceneId: first published
    // scene entry, even when the aimed monster is not its registered pack.
    function sceneWorldLevel(state) {
        if (!engine.enabled || !state.rebornDoors) return undefined
        for (const portal of engine.model().portals.values()) {
            if (portal.entry.cityId !== state.world.map_id) continue
            const door = publishedDoor(state, portal)
            if (door) return door.worldLevel > 0 ? door.worldLevel : undefined
        }
    }
    function snapshot(state) {
        if (!engine.enabled || !state.rebornDoors) return {}
        const rows = [],
            deleted = []
        for (const portal of engine.model().portals.values()) {
            const door = publishedDoor(state, portal)
            if (door)
                rows.push({
                    door_obj_id: portal.row.id,
                    scene_id: portal.entry.cityId,
                    monster_spawned: door.objectId !== undefined,
                    world_level: door.worldLevel,
                    door_map_id: portal.row.cityId,
                })
            else deleted.push(portal.row.id)
        }
        return { active_door_scene: rows, del_active_door_scene_list: deleted }
    }
    function retire(c, active) {
        const key = `${active.portal.entry.cityId}:${active.identity.objectId}`,
            old = c.state.worldObjects?.[key]
        if (old)
            c.state.worldObjects[key] = {
                ...old,
                active: false,
                complete: true,
                next_time: 0,
                expand_data: {
                    ...old.expand_data,
                    battle_group: { ...old.expand_data?.battle_group, world_indexes: [] },
                },
            }
        if (c.state.combat?.map_id === c.state.world.map_id && c.state.world.map_id === active.portal.entry.cityId) {
            activateCombatGroup(c.state, {
                root: ((3n << 56n) | BigInt(active.identity.objectId)).toString(),
                scopeKey: `reborn:${c.state.rebornDoors.ownerId}:${active.identity.cycle}:${active.portal.key}:${active.identity.objectId}`,
                packIds: active.door.packIds,
                active: false,
                sourceKind: 'runtime',
            })
        }
        engine.leave(c.state)
    }
    function depart(c, destination) {
        if (!engine.enabled) return
        const active = engine.active(c.state)
        if (active && c.state.world.map_id === active.portal.entry.cityId && destination !== c.state.world.map_id)
            retire(c, active)
    }
    function project(c) {
        if (!engine.enabled || c.state.sharedTeamRun) return false
        prepare(c)
        const abandoned = engine.active(c.state)
        if (abandoned && abandoned.portal.entry.cityId !== c.state.world.map_id) retire(c, abandoned)
        const state = c.state,
            ledger = readDraftField(state, 'rebornDoors'),
            active = engine.active(state)
        if (!hasWorldDraft(state)) state.worldObjects = { ...state.worldObjects }
        for (const portal of engine.model().portals.values()) {
            const cycle = active?.identity.portalKey === portal.key ? active.identity.cycle : ledger.current,
                door = ledger.cycles[cycle]?.doors[portal.key],
                open = !!door && !['defeated', 'captured'].includes(door.status),
                key = portal.key,
                old = worldView(state)[key] ?? {},
                record = {
                    ...old,
                    obj_id: portal.row.id,
                    active: true,
                    complete: open,
                    time:
                        old.claims?.rebornDoor?.cycle === cycle && old.complete === open && old.time > 0
                            ? old.time
                            : c.now,
                    next_time: 0,
                    state_data: { ...old.state_data, complete: open },
                    claims: {
                        ...old.claims,
                        rebornDoor: { role: 'portal', ownerId: ledger.ownerId, cycle, portalKey: key },
                    },
                }
            if (JSON.stringify(old) !== JSON.stringify(record)) putWorld(state, key, record)
        }
        if (!active || active.portal.entry.cityId !== state.world.map_id) return true
        const { identity, door, portal } = active,
            key = `${state.world.map_id}:${identity.objectId}`,
            old = worldView(state)[key] ?? {},
            pos = position(portal.target.position),
            record = {
                ...old,
                obj_id: identity.objectId,
                active: door.status === 'entered',
                complete: ['defeated', 'captured'].includes(door.status),
                time: door.enteredAt,
                next_time: 0,
                pos,
                claims: {
                    ...old.claims,
                    rebornDoor: {
                        role: 'enemy',
                        ownerId: ledger.ownerId,
                        cycle: identity.cycle,
                        portalKey: portal.key,
                    },
                },
                expand_data: {
                    ...old.expand_data,
                    dynamic_obj: {
                        refresh_pos_id: portal.target.id,
                        spawner_id: door.spawnerId,
                        expand_id: door.groupId,
                        source_type: 3,
                        reborn_pos_id: portal.target.id,
                        refresh_id: identity.objectId,
                    },
                },
            }
        putWorld(state, key, record)
        const battle = combatState(state, c.now),
            root = ((3n << 56n) | BigInt(identity.objectId)).toString()
        activateCombatGroup(state, {
            root,
            scopeKey: `reborn:${ledger.ownerId}:${identity.cycle}:${portal.key}:${identity.objectId}`,
            packIds: door.packIds,
            active: record.active,
            activatedAtMs: String(door.enteredAt * 1000),
            sourceKind: 'runtime',
            adoptExisting: true,
        })
        const monsters = door.packIds.map((packId, slot) => {
            const uid = (BigInt(root) | (BigInt(slot) << 32n)).toString(),
                definition = enemyDefinition(tables, state, uid)
            ensure(definition?.pack_id === packId, 'Reborn enemy source is unavailable', ErrorCode.NoEnemyConf)
            let actor = battle.entities[uid]
            if (!actor) {
                const prior = old.expand_data?.battle_group?.monsters?.find((row) => row.uid === uid),
                    hp = ['defeated', 'captured'].includes(door.status)
                        ? 0
                        : prior?.enemy_pack === packId
                          ? Math.min(prior.hp, definition.max_hp)
                          : definition.max_hp
                ensure(
                    !prior || (prior.enemy_pack === packId && Number.isSafeInteger(prior.hp) && prior.hp >= 0),
                    'Saved reborn enemy vitals are damaged',
                    ErrorCode.GameConfig,
                )
                actor = battle.entities[uid] = {
                    uuid: uid,
                    ...definition,
                    hp,
                    sp: 0,
                    alive_state: hp ? 0 : 1,
                    updated_at: c.now,
                }
            }
            return {
                uid,
                obj_type: 3,
                id: definition.config_id,
                enemy_pack: packId,
                level: definition.level,
                hp: actor.hp,
                obj_key: { obj_id: identity.objectId, obj_index: slot, group_id: door.groupId },
                move: { pos, move_status: 1, area_id: state.world.area_id },
            }
        })
        record.expand_data.battle_group = {
            monsters,
            world_indexes: monsters.flatMap((row, index) => (row.hp > 0 ? [index] : [])),
        }
        return true
    }
    function transfer(c, request, taskPoint) {
        if (!engine.enabled || taskPoint) return
        prepare(c)
        const model = engine.model(),
            point = request.point_id ? tables.find('world_borthpos', request.point_id) : null,
            targetMap = point?.cityId || request.map_id,
            active = engine.active(c.state)
        if (active && c.state.world.map_id === active.portal.entry.cityId && targetMap === c.state.world.map_id) return
        const portal = model.scenes.get(targetMap)
        if (portal) {
            ensure(!c.state.sharedTeamRun, 'Shared reborn instances are deferred', ErrorCode.FunctionClosed)
            const admission = engine.admitEntry(c.state, point?.id ?? portal.entry.id, c.now)
            ensure(admission, 'Reborn entry point is not admitted', ErrorCode.PointInvalid)
            ensure(
                !request.map_id || request.map_id === portal.entry.cityId,
                'Reborn door target map mismatch',
                ErrorCode.PointInvalid,
            )
            const action = tables.find('world_interact', Number(String(portal.row.interactOptions).split('|')[0]))
            requireWorldInteractionRange(c, {
                position: position(portal.row.position),
                baseCm: action.interactRange * 100,
                scope: 'reborn-door-entry',
                targetId: portal.row.id,
                spawnerId: portal.spawner.id,
                objectType: 601,
            })
            if (!action.battleInteract)
                ensure(!playerIsInBattle(c.state), 'Reborn door is unavailable in battle', ErrorCode.PlayerInFight)
            engine.enter(c.state, admission, c.now)
        } else if (active && targetMap && targetMap !== c.state.world.map_id) {
            ensure(point?.id === active.portal.exit.id, 'Reborn return point mismatch', ErrorCode.PointInvalid)
            const action = tables.find(
                'world_interact',
                Number(String(active.portal.exitObject.interactOptions).split('|')[0]),
            )
            requireWorldInteractionRange(c, {
                position: position(active.portal.exitObject.position),
                baseCm: action.interactRange * 100,
                scope: 'reborn-door-return',
                targetId: active.portal.exitObject.id,
            })
            if (!action.battleInteract)
                ensure(!playerIsInBattle(c.state), 'Reborn return is unavailable in battle', ErrorCode.PlayerInFight)
            retire(c, active)
        }
    }
    function settle(c, ownedDeaths = new Set()) {
        if (!engine.enabled || c.state.sharedTeamRun) return false
        const active = engine.active(c.state)
        if (!active || active.portal.entry.cityId !== c.state.world.map_id || active.door.status !== 'entered')
            return false
        const battle = c.state.combat,
            root = ((3n << 56n) | BigInt(active.identity.objectId)).toString(),
            activation = battle?.enemyActivations?.[root],
            proofs = []
        if (battle?.map_id !== c.state.world.map_id || !activation?.active) return false
        for (let slot = 0; slot < active.door.packIds.length; slot++) {
            const uid = (BigInt(root) | (BigInt(slot) << 32n)).toString(),
                actor = battle.entities[uid],
                terminal = battle.enemyTerminals?.[uid]
            if (!actor || actor.pack_id !== active.door.packIds[slot] || actor.hp !== 0) continue
            if (actor.captured === true && currentCaptureResult(c.state, uid)) proofs.push({ uid, kind: 'capture' })
            else if (
                ownedDeaths.has(uid) &&
                terminal?.generation === activation.generation &&
                terminal.pack_id === actor.pack_id &&
                actor.alive_state === 1
            )
                proofs.push({ uid, kind: 'kill' })
        }
        const fresh = proofs.filter((proof) => !active.door.outcomes?.[proof.uid]),
            loot = fresh
                .filter((proof) => proof.kind === 'kill')
                .map((proof) =>
                    grantRebornDoorKillRewards(c, proof.uid, battle.entities[proof.uid], activation.generation),
                ),
            catches = fresh
                .filter((proof) => proof.kind === 'capture')
                .map((proof) =>
                    grantRebornDoorCaptureRewards(c, proof.uid, battle.entities[proof.uid], activation.generation),
                ),
            completed = engine.acceptOutcomes(c.state, fresh, c.now),
            key = `${c.state.world.map_id}:${active.identity.objectId}`,
            old = c.state.worldObjects[key],
            monsters = old.expand_data.battle_group.monsters,
            changed = monsters.some((item) => battle.entities[item.uid]?.hp !== item.hp)
        engine.recordKillRewards(
            c.state,
            loot.map((item) => item.receipt),
        )
        engine.recordCaptureRewards(
            c.state,
            catches.map((item) => item.receipt),
        )
        for (const item of loot) c.push('CSProtoFightReward', item.packet)
        for (const item of catches) if (item.packet) c.push('CSProtoFightReward', item.packet)
        if (completed) {
            project(c)
            const { claims, ...wire } = c.state.worldObjects[key]
            c.push('CSProtoWorldMapMarkListSync', snapshot(c.state))
            c.push('CSProtoWorldMapSync', {
                cmd: 0,
                map_id: c.state.world.map_id,
                map_info: { creator_id: c.id, map_id: c.state.world.map_id, objs: [wire] },
            })
        } else if (changed) {
            const current = monsters.map((item) => ({ ...item, hp: battle.entities[item.uid]?.hp ?? item.hp }))
            c.state.worldObjects = {
                ...c.state.worldObjects,
                [key]: {
                    ...old,
                    expand_data: {
                        ...old.expand_data,
                        battle_group: {
                            ...old.expand_data.battle_group,
                            monsters: current,
                            world_indexes: current.flatMap((item, slot) => (item.hp > 0 ? [slot] : [])),
                        },
                    },
                },
            }
        }
        return completed
    }
    function refresh(c) {
        if (!due(c.state, c.now)) return false
        project(c)
        c.push('CSProtoWorldMapMarkListSync', snapshot(c.state))
        const objs = [...engine.model().portals.values()]
            .filter((portal) => portal.row.cityId === c.state.world.map_id)
            .map((portal) => {
                const { claims, ...wire } = c.state.worldObjects[portal.key]
                return wire
            })
        if (objs.length)
            c.push('CSProtoWorldMapSync', {
                cmd: 0,
                map_id: c.state.world.map_id,
                map_info: { creator_id: c.id, map_id: c.state.world.map_id, objs },
            })
        return true
    }
    return {
        enabled: engine.enabled,
        engine,
        prepare,
        project,
        snapshot,
        sceneWorldLevel,
        transfer,
        depart,
        settle,
        due,
        refresh,
    }
}
