import policy from '../configs/world-boss-respawn-policy.json' with { type: 'json' }
import { createHash } from 'node:crypto'
import { timedSpawnerRebirth } from './world-rebirth-rule.js'
import { worldBossMarkedSource, worldBossDailyExhausted, worldBossQuotaResetAt } from './world-boss-daily.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { worldView, putWorld } from './world-object-draft.js'
import { readDraftField } from './dirty-rows.js'

export const bossUint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => bossUint(n) && n > 0,
    plain = (v) => v && typeof v === 'object' && !Array.isArray(v)
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.enabled === true &&
        policy.cooldownSource === 'world_spawner.spawnerReborn' &&
        policy.cooldownUnit === 'seconds' &&
        policy.rebirthType === 6 &&
        policy.sourceModel === 'current-marked-static-single-boss' &&
        policy.quota === 'later-of-cooldown-and-next-business-boundary' &&
        policy.legacy === 'no-backfill' &&
        policy.offline === 'one-observed-new-life-no-rewards',
    'Boss respawn policy is unavailable',
    ErrorCode.GameConfig,
)

export function bossRespawnLedger(state) {
    const root = readDraftField(state, 'worldBossRespawns')
    if (root === undefined)
        return { version: 1, revision: 0, entries: {}, next_check: 0, observed_map: 0, pending_maps: [] }
    ensure(
        plain(root) &&
            root.version === 1 &&
            bossUint(root.revision) &&
            plain(root.entries) &&
            bossUint(root.next_check) &&
            bossUint(root.observed_map) &&
            Array.isArray(root.pending_maps) &&
            root.pending_maps.every(positive),
        'Boss respawn ledger is damaged',
        ErrorCode.GameConfig,
    )
    for (const [key, row] of Object.entries(root.entries))
        ensure(
            plain(row) &&
                key === `${row.map_id}:${row.object_id}` &&
                [
                    row.map_id,
                    row.object_id,
                    row.pack_id,
                    row.enemy_id,
                    row.death_time,
                    row.cooldown_due,
                    row.cycle,
                ].every(positive) &&
                row.cooldown_due > row.death_time &&
                bossUint(row.available_at) &&
                ['cooling', 'alive', 'retired'].includes(row.phase) &&
                typeof row.signature === 'string' &&
                /^[a-f0-9]{64}$/.test(row.death_key) &&
                /^[a-f0-9]{64}$/.test(row.owned_record_hash) &&
                positive(row.death_generation) &&
                typeof row.death_scope === 'string' &&
                row.death_scope.length > 0,
            'Boss respawn record is damaged',
            ErrorCode.GameConfig,
        )
    return root
}
export function bossRespawnRecordHash(record) {
    const sorted = (value) =>
        Array.isArray(value)
            ? value.map(sorted)
            : plain(value)
              ? Object.fromEntries(
                    Object.keys(value)
                        .sort()
                        .map((key) => [key, sorted(value[key])]),
                )
              : value
    const { claims, ...body } = record
    return createHash('sha256')
        .update(JSON.stringify(sorted(body)))
        .digest('hex')
}
export function bossRespawnSource(tables, state, map, objectId) {
    if (state.sharedTeamRun || tables.find('world_city', map)?.type !== 1) return null
    // worldBossMarkedSource below indexes the exact map, marker types,
    // object, pack and enemy. Do not rescan the marker table per timer.
    const row = tables.find('worldmap_' + map, objectId),
        spawner = row && tables.find('world_spawner', row.spawnerId),
        group = row && tables.find('world_enemy_group', row.expandId),
        ids = String(group?.enemyList ?? '')
            .split('|')
            .filter(Boolean)
            .map(Number)
    if (
        !row ||
        row.cityId !== map ||
        row.isstory !== 0 ||
        row.initStatus !== 0 ||
        row.initialCompleteState !== 0 ||
        row.fsm ||
        row.blueprint ||
        row.statusReward ||
        spawner?.objectType !== 50 ||
        !/^6\|\d+$/.test(String(spawner.spawnerReborn)) ||
        ids.length !== 1 ||
        !positive(ids[0])
    )
        return null
    const pack = tables.find('enemy_pack', ids[0]),
        record = worldView(state)?.[`${map}:${objectId}`]
    if (
        !pack ||
        record?.expand_data?.dynamic_obj ||
        !worldBossMarkedSource(tables, map, objectId, pack.id, pack.enemyId)
    )
        return null
    const signature = JSON.stringify([
        map,
        objectId,
        row.spawnerId,
        row.expandId,
        pack.id,
        pack.enemyId,
        record?.gm_level ?? 0,
        record?.gm_dungeon_id ?? 0,
        record?.gm_dungeon_group_idx ?? 0,
    ])
    return { row, spawner, pack, signature, guid: ((3n << 56n) | BigInt(objectId)).toString() }
}
export function bossRespawnAvailableAt(tables, state, row, now) {
    return Math.max(
        row.cooldown_due,
        worldBossDailyExhausted(
            tables,
            state,
            row.map_id,
            { pack_id: row.pack_id, config_id: row.enemy_id },
            now,
            row.object_id,
        )
            ? worldBossQuotaResetAt(tables, now)
            : 0,
    )
}
export function ownedBossRespawn(tables, state, map, objectId, packId, enemyId) {
    const row = bossRespawnLedger(state).entries[`${map}:${objectId}`]
    if (!row || row.phase !== 'cooling' || row.pack_id !== packId || row.enemy_id !== enemyId) return null
    return ownedBossSource(tables, state, row) ? row : null
}
// The refresh loop has already validated the complete ledger. Resolve and
// verify this source once, without validating every sibling a second time.
export function ownedBossSource(tables, state, row) {
    const { map_id: map, object_id: objectId } = row
    const source = bossRespawnSource(tables, state, map, objectId),
        record = worldView(state)?.[`${map}:${objectId}`]
    return source?.signature === row.signature &&
        source.pack.id === row.pack_id &&
        source.pack.enemyId === row.enemy_id &&
        record?.active === false &&
        record.time === row.death_time &&
        record.next_time === row.available_at &&
        bossRespawnRecordHash(record) === row.owned_record_hash
        ? source
        : null
}
export function recordWorldBossRespawn(tables, state, fact) {
    if (!fact || !positive(fact.generation) || !fact.scope_key) return false
    if (!worldBossMarkedSource(tables, fact.map_id, fact.object_id, fact.enemy_pack_id, fact.enemy_id)) return false
    const source = bossRespawnSource(tables, state, fact.map_id, fact.object_id),
        seconds = source ? (timedSpawnerRebirth(tables, source.spawner.id)?.seconds ?? null) : null
    if (!source || source.pack.id !== fact.enemy_pack_id || source.pack.enemyId !== fact.enemy_id || seconds === null)
        return false
    const old = bossRespawnLedger(state),
        key = `${fact.map_id}:${fact.object_id}`,
        deathKey = createHash('sha256')
            .update(JSON.stringify([fact.actor_guid, fact.runtime_epoch, fact.generation, fact.scope_key]))
            .digest('hex')
    if (old.entries[key]?.death_key === deathKey) return false
    ensure(
        old.revision < 0xffffffff && positive(fact.time) && positive(fact.time + seconds),
        'Boss respawn clock exhausted',
        ErrorCode.GameConfig,
    )
    const record = worldView(state)?.[key],
        row = {
            map_id: fact.map_id,
            object_id: fact.object_id,
            pack_id: fact.enemy_pack_id,
            enemy_id: fact.enemy_id,
            signature: source.signature,
            death_key: deathKey,
            death_generation: fact.generation,
            death_scope: fact.scope_key,
            death_time: fact.time,
            cooldown_due: fact.time + seconds,
            available_at: fact.time + seconds,
            cycle: (old.entries[key]?.cycle ?? 0) + 1,
            phase: 'cooling',
            pending_update: true,
            previous_record: record === undefined ? null : structuredClone(record),
        }
    row.available_at = bossRespawnAvailableAt(tables, state, row, fact.time)
    ensure(positive(row.cycle), 'Boss respawn cycle exhausted', ErrorCode.GameConfig)
    const next = putWorld(state, key, {
        ...record,
        obj_id: fact.object_id,
        active: false,
        time: fact.time,
        next_time: row.available_at,
    })
    row.owned_record_hash = bossRespawnRecordHash(next)
    state.worldBossRespawns = {
        ...old,
        revision: old.revision + 1,
        entries: { ...old.entries, [key]: row },
        observed_map: fact.map_id,
        next_check: old.next_check ? Math.min(old.next_check, row.available_at) : row.available_at,
        pending_maps: [...new Set([...old.pending_maps, fact.map_id])],
    }
    return true
}
export function worldBossRespawnDue(state, now) {
    const root = readDraftField(state, 'worldBossRespawns')
    return !!root && (root.observed_map !== state.world.map_id || (root.next_check > 0 && root.next_check <= now))
}
