import { readDraftField } from './dirty-rows.js'
import { createHash } from 'node:crypto'
import policy from '../configs/world-enemy-respawn-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { timedSpawnerRebirth } from './world-rebirth-rule.js'
import { WorldObjectCatalog } from './world-objects.js'
import { worldView, putWorld } from './world-object-draft.js'
import { combatEnemyRoot, combatEntityView } from './combat-enemy-lifecycle.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { managedRandomHabitat } from './world-random-habitats.js'
import { bossRespawnRecordHash as recordHash } from './world-boss-respawn-state.js'

export const respawnUint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => respawnUint(value) && value > 0
const plain = (value) => value && typeof value === 'object' && !Array.isArray(value)
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
const catalogs = new WeakMap()
valid(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled &&
        policy.userApproved &&
        policy.rule === 'spawnerReborn6|N-seconds' &&
        policy.trigger === 'last-selected-member-new-death-or-capture',
    'Ordinary world respawn policy is unavailable',
)

export function worldEnemyRespawnLedger(state, borrow = false) {
    const value = borrow ? readDraftField(state, 'worldEnemyRespawns') : state.worldEnemyRespawns
    if (value === undefined)
        return {
            version: 1,
            revision: 0,
            entries: {},
            by_map: {},
            next_check: 0,
            observed_map: 0,
            pending_maps: [],
            blocked_maps: [],
        }
    valid(
        plain(value) &&
            value.version === 1 &&
            respawnUint(value.revision) &&
            plain(value.entries) &&
            plain(value.by_map) &&
            respawnUint(value.next_check) &&
            respawnUint(value.observed_map) &&
            [value.pending_maps, value.blocked_maps].every((rows) => Array.isArray(rows) && rows.every(positive)),
        'Ordinary world respawn ledger is malformed',
    )
    return value
}
export function worldEnemyRespawnMapIds(ledger, map) {
    const ids = ledger.by_map[map] ?? []
    valid(
        Array.isArray(ids) && ids.every(positive) && new Set(ids).size === ids.length,
        'Ordinary respawn map index is malformed',
    )
    return ids
}
export function checkedWorldEnemyRespawn(key, entry) {
    valid(
        plain(entry) &&
            key === `${entry.map_id}:${entry.object_id}` &&
            [
                entry.map_id,
                entry.object_id,
                entry.spawner_id,
                entry.group_id,
                entry.death_time,
                entry.due,
                entry.death_generation,
            ].every(positive) &&
            entry.due > entry.death_time &&
            [50, 51].includes(entry.object_type) &&
            Array.isArray(entry.pack_ids) &&
            entry.pack_ids.length > 0 &&
            entry.pack_ids.length <= 256 &&
            entry.pack_ids.every(positive) &&
            typeof entry.signature === 'string' &&
            typeof entry.death_scope === 'string' &&
            entry.death_scope.length > 0 &&
            /^[a-f0-9]{64}$/.test(entry.death_key) &&
            /^[a-f0-9]{64}$/.test(entry.record_hash),
        'Ordinary world respawn entry is malformed',
    )
    return entry
}
export function worldEnemyRespawnSource(tables, state, map, objectId) {
    if (state.sharedTeamRun || tables.find('world_city', map)?.type !== 1) return null
    let catalog = catalogs.get(tables)
    if (!catalog) catalogs.set(tables, (catalog = new WorldObjectCatalog(tables)))
    const row = catalog.find('worldmap_' + map, objectId)
    if (!row) return null
    const spawner = tables.find('world_spawner', row.spawnerId),
        record = worldView(state)?.[`${map}:${objectId}`]
    if (
        !spawner ||
        ![50, 51].includes(spawner.objectType) ||
        row.isstory !== 0 ||
        row.initStatus !== 0 ||
        row.initialCompleteState !== 0 ||
        row.referObject ||
        row.fsm ||
        row.blueprint ||
        row.statusReward ||
        spawner.fsm ||
        spawner.blueprint ||
        spawner.RefreshCondition ||
        record?.expand_data?.dynamic_obj ||
        record?.claims?.repair ||
        record?.complete ||
        record?.state_data?.complete ||
        (record?.state_data?.step ?? 0) !== 0
    )
        return null
    const rule = timedSpawnerRebirth(tables, spawner.id)
    if (!rule) return null
    const random = spawner.objectType === 51 ? record?.expand_data?.random_battle_group : null
    if (spawner.objectType === 51 && !random) return null
    const managed = spawner.objectType === 51 ? managedRandomHabitat(tables, row.expandId, record) : null
    const groupId = random?.record_group_id ?? row.expandId,
        group = tables.find('world_enemy_group', groupId)
    if (!group || group.appearCondition || !groupId) return null
    const packIds = String(group.enemyList).split('|').map(Number)
    valid(
        packIds.length > 0 &&
            packIds.length <= 256 &&
            packIds.every((id) => positive(id) && tables.find('enemy_pack', id)),
        'Ordinary world respawn roster is malformed',
    )
    // Limited bosses have their own quota and cooldown owner. Do not turn
    // an unimplemented limited/mixed source into an ordinary unlimited spawn.
    if (
        packIds.some((id) => {
            const pack = tables.find('enemy_pack', id)
            return pack.RefreshLimitType === 1 || pack.ECampType === 2 || pack.specialCreateType === 1
        })
    )
        return null
    const root = ((3n << 56n) | BigInt(objectId)).toString(),
        members = packIds.map((_, slot) => (BigInt(root) | (BigInt(slot) << 32n)).toString()),
        signature = JSON.stringify([
            map,
            objectId,
            row.spawnerId,
            row.expandId,
            groupId,
            packIds,
            record?.gm_level ?? 0,
            random?.random_groups ?? null,
            managed?.source.generation ?? null,
        ])
    return { row, spawner, groupId, packIds, root, members, signature, rule, pos: catalog.object(map, objectId).pos }
}
export function ownedWorldEnemyRespawn(tables, state, key, entry) {
    checkedWorldEnemyRespawn(key, entry)
    const record = worldView(state)?.[key]
    if (
        !record ||
        record.active !== false ||
        record.time !== entry.death_time ||
        record.next_time !== entry.due ||
        recordHash(record) !== entry.record_hash
    )
        return null
    const source = worldEnemyRespawnSource(tables, state, entry.map_id, entry.object_id)
    return source?.signature === entry.signature ? source : null
}
export function inactiveWorldEnemyRespawnGroup(tables, state, id) {
    const root = combatEnemyRoot(id)
    if (!root || BigInt(root) >> 56n !== 3n) return null
    const objectId = Number(BigInt(root) & 0xffffffffn),
        key = `${state.world.map_id}:${objectId}`,
        entry = state.worldEnemyRespawns?.entries?.[key]
    if (!entry) return null
    worldEnemyRespawnLedger(state)
    const source = ownedWorldEnemyRespawn(tables, state, key, entry)
    return source && source.members.includes(String(id)) ? { root, members: source.members } : null
}
export function recordWorldEnemyRetirement(tables, state, entity, now, finishes) {
    if (
        !entity ||
        entity.hp !== 0 ||
        entity.alive_state !== 1 ||
        entity.npc_duel ||
        state.sharedTeamRun ||
        !/^[1-9]\d*$/.test(String(entity.uuid)) ||
        BigInt(entity.uuid) >> 56n !== 3n ||
        state.combat?.map_id !== state.world.map_id
    )
        return false
    const id = String(entity.uuid),
        objectId = Number(BigInt(id) & 0xffffffffn),
        key = `${state.world.map_id}:${objectId}`,
        source = worldEnemyRespawnSource(tables, state, state.world.map_id, objectId),
        activation = state.combat.enemyActivations?.[combatEnemyRoot(id)]
    if (
        !source ||
        !activation?.active ||
        !source.members.includes(id) ||
        activation.packIds.length !== source.packIds.length ||
        activation.packIds.some((p, i) => p !== source.packIds[i]) ||
        entity.pack_id !== source.packIds[source.members.indexOf(id)]
    )
        return false
    if (
        activation.sourceKind !== 'runtime' &&
        activation.scopeKey !==
            `random:${state.world.map_id}:${objectId}:${worldView(state)?.[key]?.claims?.random_habitat?.generation}` &&
        !activation.scopeKey.startsWith('world-life:')
    )
        return false
    // One wire update per affected group. Keep slot identities even when
    // several members die in one report. The timer still needs every member.
    finishes?.set(source.root, { source, id })
    if (
        !source.members.every((member, slot) => {
            if (currentCaptureResult(state, member)) return true
            const life = member === id ? entity : combatEntityView(state.combat, member)
            return life?.hp === 0 && life.alive_state === 1 && !life.captured && life.pack_id === source.packIds[slot]
        })
    )
        return false
    const old = worldEnemyRespawnLedger(state),
        deathKey = createHash('sha256')
            .update(JSON.stringify([source.root, activation.generation, activation.scopeKey]))
            .digest('hex')
    if (old.entries[key]?.death_key === deathKey) return false
    valid(
        old.revision < 0xffffffff && positive(now) && positive(now + source.rule.seconds),
        'Ordinary world respawn clock is exhausted',
    )
    const previous = worldView(state)?.[key]
    if (previous?.active === false) return false // another source owns the unavailable object
    const record = {
        ...previous,
        obj_id: objectId,
        active: false,
        complete: false,
        time: now,
        next_time: now + source.rule.seconds,
    }
    const entry = {
        map_id: state.world.map_id,
        object_id: objectId,
        spawner_id: source.spawner.id,
        object_type: source.spawner.objectType,
        group_id: source.groupId,
        pack_ids: [...source.packIds],
        signature: source.signature,
        death_time: now,
        due: record.next_time,
        death_generation: activation.generation,
        death_scope: activation.scopeKey,
        death_key: deathKey,
        record_hash: recordHash(record),
    }
    putWorld(state, key, record)
    state.worldEnemyRespawns = {
        ...old,
        revision: old.revision + 1,
        entries: { ...old.entries, [key]: entry },
        by_map: {
            ...old.by_map,
            [state.world.map_id]: [...new Set([...worldEnemyRespawnMapIds(old, state.world.map_id), objectId])],
        },
        observed_map: state.world.map_id,
        next_check: old.next_check ? Math.min(old.next_check, entry.due) : entry.due,
        // A targeted battle-finish update owns the inactive edge. Refresh38
        // is for a new generation, not every cooling group on this map.
        pending_maps:
            finishes || entity.captured ? old.pending_maps : [...new Set([...old.pending_maps, state.world.map_id])],
    }
    return true
}
export function worldEnemyRespawnDue(state, now) {
    const value = readDraftField(state, 'worldEnemyRespawns')
    return (
        !!value &&
        (value.observed_map !== state.world.map_id ||
            value.pending_maps?.includes(state.world.map_id) ||
            (value.next_check > 0 && value.next_check <= now))
    )
}
