import { readDraftField } from './dirty-rows.js'
import {
    worldEnemyRespawnLedger,
    checkedWorldEnemyRespawn,
    ownedWorldEnemyRespawn,
    worldEnemyRespawnDue,
    worldEnemyRespawnMapIds,
} from './world-enemy-respawn-state.js'
import { worldSearchVisible } from './world-search-visible.js'
import { combatState } from './combat-state.js'
import { activateCombatGroup, combatEntityView } from './combat-enemy-lifecycle.js'
import { worldView, putWorld } from './world-object-draft.js'
import { refreshRandomHabitats } from './world-random-habitats.js'
import { wildBirthBatch } from './wild-births.js'
import { deleteWorldObjectAoi } from './world-object-aoi.js'
import { publishCombatEnemyActivations } from './handlers/world-combat.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

function retireRuntime(battle, members) {
    const ids = new Set(members)
    battle.skills = Object.fromEntries(
        Object.entries(battle.skills ?? {}).filter(([id, row]) => !ids.has(id) && !ids.has(row?.unit_id)),
    )
    battle.bullets = Object.fromEntries(
        Object.entries(battle.bullets ?? {}).filter(([, row]) => !ids.has(row?.unit_id)),
    )
    battle.elements = Object.fromEntries(
        Object.entries(battle.elements ?? {}).filter(([, row]) => !ids.has(row?.tar_id)),
    )
    battle.skillEffects = Object.fromEntries(
        Object.entries(battle.skillEffects ?? {}).filter(([, row]) => !ids.has(row?.uuid)),
    )
    for (const field of [
        'shields',
        'serverBreaks',
        'breakValues',
        'breakCombines',
        'energyRemainders',
        'energyNaturalRemainders',
    ])
        battle[field] = Object.fromEntries(Object.entries(battle[field] ?? {}).filter(([id]) => !ids.has(id)))
    // Keep process-wide hurt receipts and unrelated actors. A new generation
    // supplies the existing activation-time barrier, not a fresh damage log.
}
export function retireWorldEnemyLife(c, battle, source) {
    const state = c.state
    deleteWorldObjectAoi(c, { u64s: source.members })
    retireRuntime(battle, source.members)
    // A viewed specimen that later died can remain cached in the
    // guaranteed-success mode. Expire only this proven old life;
    // permanent caught pets and exact result receipts are separate.
    if (source.members.some((id) => Object.hasOwn(state.petCatchPreviews ?? {}, id))) {
        const previews = { ...state.petCatchPreviews }
        for (const id of source.members) delete previews[id]
        state.petCatchPreviews = previews
    }
}

export function activateFixedWorldLife(c, source, key, fresh, scopeKey) {
    const state = c.state
    putWorld(state, key, wildBirthBatch(c)?.(source.row, fresh, true) ?? fresh)
    activateCombatGroup(state, {
        root: source.root,
        scopeKey,
        packIds: source.packIds,
        active: true,
        activatedAtMs: c.arena_now_ms ?? BigInt(c.now) * 1000n,
        adoptExisting: false,
        sourceKind: 'explicit',
    })
}

export function publishWorldRebirth(c, updates, born) {
    const { state } = c
    const map = state.world.map_id
    const value = {
        // ServerMap.ParseObjectServerData (06028a42) only clears the previous life/cache on a
        // refresh38/42, not an interaction2. Alive replay follows this edge.
        cmd: 38,
        map_id: map,
        creator_id: c.id,
        player_id: c.id,
        notify_id: c.id,
        map_info: {
            creator_id: c.id,
            map_id: map,
            area_id: state.world.area_id,
            exist: true,
            objs: updates.map(({ claims, ...row }) => row),
        },
    }
    if (c.pushWorldObjects) c.pushWorldObjects(value)
    else c.push('CSProtoWorldMapSync', value)
    // The inactive edge already destroyed the old map unit. Do not send
    // default_objs for a random group, which could expose GenDefault's
    // missing random declaration between reset and fresh data parsing.
    if (born) publishCombatEnemyActivations({ ...c, pushBefore: c.push })
}

export function refreshWorldEnemyRespawns(c, { force = false, publish = true, checkBlocked = false, onBorn } = {}) {
    const state = c.state,
        map = state.world.map_id
    if (state.sharedTeamRun || !readDraftField(state, 'worldEnemyRespawns')) return false
    const known = worldEnemyRespawnLedger(state, true)
    if (
        !force &&
        !known.pending_maps.includes(map) &&
        !worldEnemyRespawnDue(state, c.now) &&
        !(checkBlocked && known.blocked_maps.includes(map))
    )
        return false
    const old = worldEnemyRespawnLedger(state)
    let entries = old.entries
    const ids = new Set(worldEnemyRespawnMapIds(old, map)),
        pending = new Set(old.pending_maps),
        blocked = new Set(old.blocked_maps)
    const retireClock = (key, id) => {
        if (entries === old.entries) entries = { ...old.entries }
        delete entries[key]
        ids.delete(id)
    }
    blocked.delete(map)
    let next = 0,
        mutation = false,
        born = false
    const updates = []
    for (const objectId of ids) {
        const key = `${map}:${objectId}`,
            entry = checkedWorldEnemyRespawn(key, old.entries[key])
        const source = ownedWorldEnemyRespawn(c.tables, state, key, entry)
        if (!source) {
            console.warn(
                '[world-enemy-respawn]',
                JSON.stringify({ map, object: entry.object_id, reason: 'source-or-record-owner-changed' }),
            )
            retireClock(key, objectId)
            mutation = true
            continue
        }
        if (entry.due > c.now) {
            next = next ? Math.min(next, entry.due) : entry.due
            if (pending.has(map)) updates.push(worldView(state)[key])
            continue
        }
        const previous = worldView(state)[key]
        if (
            !worldSearchVisible(source.row, { ...previous, active: true, complete: false }, state, { tables: c.tables })
        ) {
            blocked.add(map)
            continue
        }
        const battle = combatState(state, c.now),
            activation = battle.enemyActivations?.[source.root]
        if (
            (activation?.sourceKind === 'explicit' && activation.scopeKey !== entry.death_scope) ||
            source.members.some((id, slot) => {
                const life = combatEntityView(battle, id)
                return life?.hp > 0 || (life?.pack_id && life.pack_id !== source.packIds[slot])
            })
        ) {
            console.warn(
                '[world-enemy-respawn]',
                JSON.stringify({ map, object: entry.object_id, reason: 'another-living-source-owner' }),
            )
            retireClock(key, objectId)
            mutation = true
            continue
        }
        const retire = () => retireWorldEnemyLife(c, battle, source)
        if (entry.object_type === 51) {
            const projected = refreshRandomHabitats(c, {
                rebirthIds: new Set([entry.object_id]),
                publish: false,
                beforeRebirth: retire,
            })
            if (!projected.some((row) => row.obj_id === entry.object_id)) {
                blocked.add(map)
                continue
            }
        } else {
            retire()
            const { battle_group, ...expand } = previous.expand_data ?? {}
            const fresh = {
                ...previous,
                obj_id: entry.object_id,
                pos: previous.pos ?? source.pos,
                active: true,
                complete: false,
                time: c.now,
                next_time: 0,
                state_data: { step: 0, complete: false, children: [] },
                expand_data: expand,
            }
            activateFixedWorldLife(c, source, key, fresh, 'world-life:' + entry.death_key)
        }
        updates.push(worldView(state)[key])
        retireClock(key, objectId)
        mutation = true
        born = true
    }
    if (updates.length && publish) publishWorldRebirth(c, updates, born)
    else if (born && !publish) onBorn?.()
    pending.delete(map)
    if (
        mutation ||
        old.observed_map !== map ||
        old.next_check !== next ||
        JSON.stringify([...pending]) !== JSON.stringify(old.pending_maps) ||
        JSON.stringify([...blocked]) !== JSON.stringify(old.blocked_maps)
    ) {
        ensure(old.revision < 0xffffffff, 'Ordinary respawn revision is exhausted', ErrorCode.GameConfig)
        const byMap = { ...old.by_map }
        if (ids.size) byMap[map] = [...ids]
        else delete byMap[map]
        state.worldEnemyRespawns = {
            ...old,
            revision: old.revision + 1,
            entries,
            by_map: byMap,
            next_check: next,
            observed_map: map,
            pending_maps: [...pending],
            blocked_maps: [...blocked],
        }
    }
    return born
}
