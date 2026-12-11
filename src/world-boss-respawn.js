import {
    bossRespawnLedger,
    bossRespawnSource,
    bossRespawnAvailableAt,
    ownedBossRespawn,
    bossRespawnRecordHash,
    worldBossRespawnDue,
    bossUint,
} from './world-boss-respawn-state.js'
import { combatState } from './combat-state.js'
import { activateCombatGroup, combatEntityStates } from './combat-enemy-lifecycle.js'
import { enemyDefinition } from './enemy-state.js'
import { deleteWorldObjectAoi } from './world-object-aoi.js'
import { worldCondition } from './handlers/world-objects.js'
import { arenaElementPacket } from './npc-kibo-controls.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { publishCombatEnemyActivations } from './handlers/world-combat.js'

function diagnostic(row, reason) {
    console.warn('[world-boss-respawn]', JSON.stringify({ event: reason, map: row.map_id, object: row.object_id }))
}
function selfState(c, id) {
    const battle = c.state.combat,
        removals = []
    for (const [key, row] of Object.entries(battle.elements ?? {})) {
        if (row?.tar_id !== id) continue
        const uid = String(row.uniqueId ?? key)
        if (/^[1-9]\d*$/.test(uid) && BigInt(uid) < 1n << 64n)
            removals.push({ op: 2, tar_id: id, uniqueId: uid, buff: { executor_id: id, attacker_id: id } })
    }
    if (removals.length) c.push('SCProtoBattleInfoReduceNtf', arenaElementPacket(removals))
    battle.elements = Object.fromEntries(Object.entries(battle.elements ?? {}).filter(([, r]) => r?.tar_id !== id))
    battle.skills = Object.fromEntries(
        Object.entries(battle.skills ?? {}).filter(([key, r]) => key !== id && r?.unit_id !== id),
    )
    battle.skillEffects = Object.fromEntries(
        Object.entries(battle.skillEffects ?? {}).filter(([, r]) => r?.uuid !== id),
    )
    for (const key of [
        'shields',
        'serverBreaks',
        'breakValues',
        'breakCombines',
        'energyRemainders',
        'energyNaturalRemainders',
    ]) {
        if (!Object.hasOwn(battle[key] ?? {}, id)) continue
        battle[key] = { ...battle[key] }
        delete battle[key][id]
    }
    // Process-wide hurt receipts and other actors' effects/bullets are not
    // this living instance's state. Never reset them to manufacture a spawn.
}

export function refreshWorldBossRespawns(c, { force = false, publish = true, onBorn } = {}) {
    if (c.state.sharedTeamRun || !c.state.worldBossRespawns) return false
    const queued =
        Array.isArray(c.state.worldBossRespawns.pending_maps) &&
        c.state.worldBossRespawns.pending_maps.includes(c.state.world.map_id)
    if (!force && !queued && !worldBossRespawnDue(c.state, c.now)) return false
    const old = bossRespawnLedger(c.state),
        map = c.state.world.map_id,
        entries = { ...old.entries },
        changed = [],
        born = [],
        pending = new Set(old.pending_maps)
    let mutation = false,
        next = 0
    for (const [key, entry] of Object.entries(old.entries)) {
        if (entry.map_id !== map || entry.phase !== 'cooling') continue
        const source = bossRespawnSource(c.tables, c.state, map, entry.object_id),
            owned = ownedBossRespawn(c.tables, c.state, map, entry.object_id, entry.pack_id, entry.enemy_id)
        if (!source || !owned) {
            entries[key] = { ...entry, phase: 'retired', reason: 'source-or-owner-changed' }
            diagnostic(entry, 'source-or-owner-changed')
            mutation = true
            continue
        }
        const at = bossRespawnAvailableAt(c.tables, c.state, entry, c.now),
            previous = c.state.worldObjects[key]
        if (at > c.now) {
            next = next ? Math.min(next, at) : at
            if (at !== entry.available_at) {
                c.state.worldObjects = { ...c.state.worldObjects, [key]: { ...previous, next_time: at } }
                entries[key] = {
                    ...entry,
                    available_at: at,
                    owned_record_hash: bossRespawnRecordHash(c.state.worldObjects[key]),
                }
                changed.push(c.state.worldObjects[key])
                mutation = true
            }
            continue
        }
        if (
            !worldCondition(source.row.appearCond, c.state, c.tables) ||
            (source.row.disappearCond && worldCondition(source.row.disappearCond, c.state, c.tables))
        )
            continue
        const battle = combatState(c.state, c.now),
            activation = battle.enemyActivations?.[source.guid],
            existing = combatEntityStates(battle)[source.guid]
        if (existing?.hp > 0) {
            entries[key] = { ...entry, phase: 'retired', reason: 'another-live-owner' }
            diagnostic(entry, 'another-live-owner')
            mutation = true
            continue
        }
        if (activation && activation.scopeKey !== entry.death_scope && activation.sourceKind === 'explicit') {
            entries[key] = { ...entry, phase: 'retired', reason: 'another-activation-owner' }
            diagnostic(entry, 'another-activation-owner')
            mutation = true
            continue
        }
        deleteWorldObjectAoi(c, { u64s: [source.guid] })
        selfState(c, source.guid)
        const fresh = {
            ...previous,
            obj_id: entry.object_id,
            active: true,
            complete: false,
            time: c.now,
            next_time: 0,
            state_data: { step: 0, complete: false, children: [] },
        }
        if (fresh.expand_data?.battle_group) {
            const { battle_group, ...rest } = fresh.expand_data
            fresh.expand_data = rest
        }
        c.state.worldObjects = { ...c.state.worldObjects, [key]: fresh }
        const scopeKey = JSON.stringify(['boss-life', map, entry.object_id, entry.death_key, entry.cycle])
        const current = activateCombatGroup(c.state, {
            root: source.guid,
            scopeKey,
            packIds: [entry.pack_id],
            active: true,
            activatedAtMs: c.arena_now_ms ?? BigInt(c.now) * 1000n,
            adoptExisting: false,
            sourceKind: 'explicit',
        })
        const definition = enemyDefinition(c.tables, c.state, source.guid)
        ensure(
            definition &&
                definition.pack_id === entry.pack_id &&
                definition.config_id === entry.enemy_id &&
                bossUint(definition.max_hp) &&
                definition.max_hp > 0,
            'Boss rebirth attributes are unavailable',
            ErrorCode.GameConfig,
        )
        battle.entities = {
            ...battle.entities,
            [source.guid]: {
                uuid: source.guid,
                ...definition,
                hp: definition.max_hp,
                sp: 0,
                alive_state: 0,
                updated_at: c.now,
            },
        }
        entries[key] = {
            ...entry,
            phase: 'alive',
            available_at: 0,
            born_at: c.now,
            born_generation: current.generation,
            born_scope: scopeKey,
        }
        changed.push(fresh)
        born.push({ uuid: source.guid, hp: definition.max_hp, sp: 0, alive_state: 0, reason: 0 })
        mutation = true
    }
    if (old.pending_maps.includes(map)) {
        for (const [key, row] of Object.entries(entries))
            if (
                row.map_id === map &&
                row.phase === 'cooling' &&
                ownedBossRespawn(c.tables, c.state, map, row.object_id, row.pack_id, row.enemy_id) &&
                !changed.some((o) => o.obj_id === row.object_id)
            )
                changed.push(c.state.worldObjects[key])
    }
    if (changed.length) pending.add(map)
    else if (old.pending_maps.includes(map)) pending.delete(map)
    if (publish && changed.length) {
        const objs = changed.map(({ claims, ...row }) => row),
            defaults = born.map((r) => Number(BigInt(r.uuid) & 0xffffffffn))
        c.push('CSProtoWorldMapSync', {
            cmd: 38,
            map_id: map,
            map_info: {
                creator_id: c.id,
                map_id: map,
                area_id: c.state.world.area_id,
                exist: true,
                objs,
                ...(defaults.length ? { default_objs: defaults } : {}),
            },
        })
        if (born.length) publishCombatEnemyActivations({ ...c, pushBefore: c.push })
        pending.delete(map)
    } else if (!publish && changed.length) {
        pending.delete(map) // caller publishes a full world snapshot.
        if (born.length) onBorn?.(born)
    }
    if (
        mutation ||
        old.observed_map !== map ||
        old.next_check !== next ||
        JSON.stringify(old.pending_maps) !== JSON.stringify([...pending])
    ) {
        ensure(old.revision < 0xffffffff, 'Boss respawn revision exhausted', ErrorCode.GameConfig)
        c.state.worldBossRespawns = {
            ...old,
            revision: old.revision + 1,
            entries,
            observed_map: map,
            next_check: next,
            pending_maps: [...pending],
        }
    }
    return changed.length > 0
}
