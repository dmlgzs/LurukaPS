import policy from '../configs/world-boss-daily-policy.json' with { type: 'json' }
import { createHash } from 'node:crypto'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { readDraftField } from './dirty-rows.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    settings = new WeakMap(),
    catalogs = new WeakMap(),
    bindings = new WeakMap()
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.scope === 'account-map-enemy' &&
        policy.consume === 'accepted-alive-to-dead-only' &&
        policy.limitSource === 'game.BOSS_RESPAWN_LIMIT' &&
        policy.resetHourSource === 'game.DAILY_REFRESH_TIME' &&
        policy.timezoneHours === 8 &&
        policy.legacy === 'no-backfill' &&
        policy.admission === 'deny-new-aoi-presence-when-exhausted' &&
        policy.sourceModel === 'current-marked-single-boss-world-group' &&
        policy.quotaHold === 'client-projection-until-next-business-boundary',
    'Limited boss daily policy is unavailable',
    ErrorCode.GameConfig,
)

function config(tables) {
    if (!settings.has(tables)) {
        const read = (title) => {
            const rows = tables.get('game').filter((r) => r.title === title)
            ensure(
                rows.length === 1 && /^\d+$/.test(String(rows[0].value)),
                'Boss daily calendar configuration is missing',
                ErrorCode.GameConfig,
            )
            return Number(rows[0].value)
        }
        const limit = read('BOSS_RESPAWN_LIMIT'),
            hour = read('DAILY_REFRESH_TIME')
        ensure(
            positive(limit) && uint(hour) && hour < 24,
            'Boss daily calendar configuration is invalid',
            ErrorCode.GameConfig,
        )
        settings.set(tables, { limit, hour })
    }
    return settings.get(tables)
}
export function worldBossQuotaDay(tables, now) {
    ensure(uint(now), 'Boss daily timestamp is invalid', ErrorCode.GameConfig)
    return Math.floor((now + (policy.timezoneHours - config(tables).hour) * 3600) / 86400)
}
export function worldBossQuotaResetAt(tables, now) {
    const at = (worldBossQuotaDay(tables, now) + 1) * 86400 - (policy.timezoneHours - config(tables).hour) * 3600
    ensure(positive(at) && at > now, 'Boss quota boundary is invalid', ErrorCode.GameConfig)
    return at
}
function ledger(state) {
    const value = readDraftField(state, 'worldBossDaily')
    if (value === undefined) return { version: 1, revision: 0, records: {}, pending_maps: [] }
    ensure(
        value &&
            value.version === 1 &&
            uint(value.revision) &&
            value.records &&
            typeof value.records === 'object' &&
            !Array.isArray(value.records) &&
            Array.isArray(value.pending_maps) &&
            value.pending_maps.every(positive),
        'Boss daily quota ledger is damaged',
        ErrorCode.GameConfig,
    )
    for (const [key, row] of Object.entries(value.records)) {
        ensure(
            /^[1-9]\d*:[1-9]\d*$/.test(key) &&
                row &&
                uint(row.day) &&
                uint(row.count) &&
                uint(row.last_time) &&
                Array.isArray(row.receipts) &&
                row.receipts.length === row.count &&
                row.receipts.every((r) => typeof r === 'string' && /^[a-f0-9]{64}$/.test(r)) &&
                new Set(row.receipts).size === row.receipts.length,
            'Boss daily quota record is damaged',
            ErrorCode.GameConfig,
        )
    }
    return value
}
function markedBosses(tables) {
    if (!catalogs.has(tables)) {
        const result = new Map(),
            sources = new Map()
        // Same current mark types and pack->enemy lookup as native
        // MapBossRefreshInfo.EnsureBossEnemyPackCache06028873/6e.
        for (const mark of tables.get('world_filter_mark')) {
            if (![11, 96, 15].includes(mark.markType) || !positive(mark.worldId) || !positive(mark.worldmapId)) continue
            const pack = tables.find('enemy_pack', mark.param)
            if (
                tables.find('world_city', mark.worldId)?.type !== 1 ||
                pack?.RefreshLimitType !== 1 ||
                pack.ECampType === 2 ||
                pack.specialCreateType === 1
            )
                continue
            ensure(positive(pack.enemyId), 'Boss marker enemy configuration is damaged', ErrorCode.GameConfig)
            if (!result.has(mark.worldId)) result.set(mark.worldId, new Set())
            result.get(mark.worldId).add(pack.enemyId)
            sources.set(`${mark.worldId}:${mark.worldmapId}:${pack.id}`, pack.enemyId)
        }
        catalogs.set(tables, result)
        bindings.set(tables, sources)
    }
    return catalogs.get(tables)
}
function markedSource(tables, map, objectId, pack, enemy) {
    markedBosses(tables)
    return bindings.get(tables).get(`${map}:${objectId}:${pack}`) === enemy
}
export { markedSource as worldBossMarkedSource }

// Only the existing, qualified live death producer supplies this fact. Never
// replay the bounded worldBossDeathFacts array or historical kill totals here.
export function recordLimitedBossDefeat(tables, state, fact) {
    if (!fact || !markedSource(tables, fact.map_id, fact.object_id, fact.enemy_pack_id, fact.enemy_id)) return false
    const day = worldBossQuotaDay(tables, fact.time),
        { limit } = config(tables),
        old = ledger(state),
        key = `${fact.map_id}:${fact.enemy_id}`,
        saved = old.records[key],
        current = saved?.day === day ? saved : { day, count: 0, last_time: 0, receipts: [] },
        receipt = createHash('sha256')
            .update(
                JSON.stringify([fact.actor_guid, fact.runtime_epoch, fact.generation ?? null, fact.scope_key ?? null]),
            )
            .digest('hex')
    if (current.receipts.includes(receipt)) return false
    if (current.count >= limit) {
        console.warn(
            '[world-boss-daily]',
            JSON.stringify({ event: 'defeat-after-quota-exhausted', map: fact.map_id, enemy: fact.enemy_id }),
        )
        return false
    }
    ensure(old.revision < 0xffffffff, 'Boss daily quota revision exhausted', ErrorCode.GameConfig)
    state.worldBossDaily = {
        version: 1,
        revision: old.revision + 1,
        records: {
            ...old.records,
            [key]: { day, count: current.count + 1, last_time: fact.time, receipts: [...current.receipts, receipt] },
        },
        pending_maps: [...new Set([...old.pending_maps, fact.map_id])],
    }
    return true
}

export function worldBossDailySnapshot(tables, state, map, now) {
    if (state.sharedTeamRun || tables.find('world_city', map)?.type !== 1) return []
    const value = ledger(state),
        day = worldBossQuotaDay(tables, now),
        { limit } = config(tables),
        ids = new Set(markedBosses(tables).get(map) ?? [])
    for (const key of Object.keys(value.records)) if (key.startsWith(map + ':')) ids.add(Number(key.split(':')[1]))
    return [...ids]
        .sort((a, b) => a - b)
        .map((id) => {
            const row = value.records[`${map}:${id}`],
                current = row?.day === day
            return {
                boss_id: id,
                refresh_count: current ? Math.min(limit, row.count) : 0,
                last_refresh_time: String(current ? row.last_time : 0),
            }
        })
}

// Administrative view of today's used defeats, and a way to give them back.
export function worldBossUses(tables, state, now) {
    const day = worldBossQuotaDay(tables, now),
        { limit } = config(tables)
    return Object.entries(ledger(state).records)
        .filter(([, row]) => row.day === day)
        .map(([key, { count }]) => {
            const [map, enemy] = key.split(':').map(Number)
            return { key, map, enemy, count, limit }
        })
}
export function setWorldBossUses(state, key, count, now) {
    const old = ledger(state),
        { [key]: row, ...others } = old.records
    state.worldBossDaily = {
        ...old,
        revision: old.revision + 1,
        records: count ? { ...old.records, [key]: { ...row, count, receipts: row.receipts.slice(-count) } } : others,
        pending_maps: [...new Set([...old.pending_maps, Number(key.split(':')[0])])],
    }
    // A boss held until the next day is due again at its own respawn time.
    const respawns = readDraftField(state, 'worldBossRespawns')
    if (respawns?.next_check > now) state.worldBossRespawns = { ...respawns, next_check: now }
}

export function worldBossDailyExhausted(tables, state, map, definition, now, objectId) {
    if (state.sharedTeamRun || definition?.npc_duel || tables.find('world_city', map)?.type !== 1) return false
    const pack = tables.find('enemy_pack', definition?.pack_id)
    if (
        pack?.RefreshLimitType !== 1 ||
        pack.enemyId !== definition.config_id ||
        pack.ECampType === 2 ||
        pack.specialCreateType === 1
    )
        return false
    if (!markedSource(tables, map, objectId, pack.id, pack.enemyId)) return false
    const row = ledger(state).records[`${map}:${pack.enemyId}`]
    return row?.day === worldBossQuotaDay(tables, now) && row.count >= config(tables).limit
}

export function publishWorldBossDaily(c, force = false, heldObjects = []) {
    const map = c.state.world.map_id
    const known = readDraftField(c.state, 'worldBossDaily')
    if (!force && (!known || (Array.isArray(known.pending_maps) && !known.pending_maps.includes(map)))) return
    const old = ledger(c.state)
    const pending = old.pending_maps.includes(map)
    if (!pending && !force) return
    const value = {
        cmd: 47,
        map_id: map,
        map_info: {
            creator_id: c.id,
            map_id: map,
            exist: true,
            area_id: c.state.world.area_id,
            ...(heldObjects.length ? { objs: heldObjects } : {}),
        },
        boss_refresh_infos: worldBossDailySnapshot(c.tables, c.state, map, c.now),
    }
    if (c.pushWorldObjects) c.pushWorldObjects(value)
    else c.push('CSProtoWorldMapSync', value)
    if (pending) c.state.worldBossDaily = { ...old, pending_maps: old.pending_maps.filter((id) => id !== map) }
}
