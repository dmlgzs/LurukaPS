import { managedRandomHabitat, remoteHabitatGroup } from './world-random-habitats.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { worldView } from './world-object-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { WorldObjectCatalog } from './world-objects.js'
import { worldCondition } from './handlers/world-objects.js'
import { trackingConditionResult } from './pet-tracking-conditions.js'
import { tableExportManifest } from './table-source.js'
import {
    isEnemySlotPlaceholder,
    trackingSpawnIdentity,
    supersedesTrackingDeath,
    trackingDeathBlocks,
} from './pet-tracking-scope.js'
import { combatEntityView } from './combat-enemy-lifecycle.js'
import { enemyBasePetId } from './world-enemy-appearance.js'

const models = new WeakMap()
const sources = new WeakMap()
const uint = (n) => Number.isInteger(n) && n > 0 && n <= 0xffffffff
const position = (p) =>
    p && ['x', 'y', 'z'].every((k) => Number.isInteger(p[k]) && p[k] >= -0x80000000 && p[k] <= 0x7fffffff)
const catchable = (source, pack) =>
    pack && source.pets.get(pack.pet) === 1 && pack.uncatchable !== 1 && pack.special !== 1
const uuid = (object, slot) => String((3n << 56n) | (BigInt(slot) << 32n) | BigInt(object))
// These are in-memory indexes of the caller's current tables, not another
// exported snapshot. No historical table is used to fill missing definitions.
export function currentPetTrackingSources(tables) {
    if (sources.has(tables)) return sources.get(tables)
    const rows = (name) => {
        const value = tables.get(name)
        ensure(
            Array.isArray(value) &&
                value.every((row) => uint(row?.id)) &&
                new Set(value.map((row) => row.id)).size === value.length,
            'Invalid current pet tracking table identities: ' + name,
            ErrorCode.GameConfig,
        )
        return value
    }
    const pets = new Map(rows('pet').map((row) => [row.id, row.IsCatch])),
        species = new Map(
            rows('enemy').map((enemy) => {
                const pet = enemyBasePetId(tables, enemy)
                // TDEnemy.GetBasePetId resolves category 30 through pet_customized.
                // A dangling template cannot identify a catchable species.
                if (enemy.petCategory === 30 && enemy.petId > 0 && !uint(pet))
                    console.warn('[pet-tracking]', {
                        enemyId: enemy.id,
                        customizedId: enemy.petId,
                        reason: 'missing-customized-species',
                    })
                return [enemy.id, uint(pet) ? pet : 0]
            }),
        ),
        packs = new Map(
            rows('enemy_pack').map((row) => {
                const pet = species.get(row.enemyId) ?? 0
                return [row.id, { pet, uncatchable: row.uncatchableType, special: row.specialCreateType }]
            }),
        ),
        maps = new Set(
            rows('world_city')
                .filter((row) => row.type === 1)
                .map((row) => row.id),
        ),
        result = { pets, packs, maps }
    sources.set(tables, result)
    return result
}
function condition(value, state, context, tables) {
    return trackingConditionResult(() => worldCondition(value, state, tables), value, context)
}
function visible(row, record, state, map, tables) {
    if (record?.active === false || (record?.active === undefined && row.initStatus === 1)) return false
    if (record?.complete ?? !!row.initialCompleteState) return false
    if (condition(row.appearCond, state, { map_id: map, obj_id: row.id, field: 'appearCond' }, tables) !== true)
        return false
    if (
        row.disappearCond &&
        condition(row.disappearCond, state, { map_id: map, obj_id: row.id, field: 'disappearCond' }, tables) !== false
    )
        return false
    return true
}
function pool(value) {
    const result = new Set()
    for (const part of String(value ?? '')
        .split('|')
        .filter(Boolean)) {
        const [when, values, ...extra] = part.split('#'),
            entries = String(values ?? '')
                .split(',')
                .map(Number)
        ensure(
            !extra.length &&
                [0, 1, 2].includes(Number(when)) &&
                entries.length % 2 === 0 &&
                entries.every(Number.isInteger),
            'Invalid pet tracking random pool',
            ErrorCode.GameConfig,
        )
        for (let i = 0; i < entries.length; i += 2) {
            ensure(entries[i] > 0 && entries[i + 1] >= 0, 'Invalid pet tracking random weight', ErrorCode.GameConfig)
            if (entries[i + 1] > 0) result.add(entries[i])
        }
    }
    return result
}
// Cache only possible snapshot keys. A mutable child of a published
// world can still acquire a group, so keep it in the live checks.
const snapshotKeys = new WeakMap()
function trackingKeys(records) {
    const cached = snapshotKeys.get(records)
    if (cached) return cached
    if (!Object.isFrozen(records)) return Object.keys(records)
    const keys = []
    for (const key in records) {
        const row = records[key],
            expand = row?.expand_data
        if (expand?.battle_group || expand?.random_battle_group || !Object.isFrozen(row) || !Object.isFrozen(expand))
            keys.push(key)
    }
    snapshotKeys.set(records, keys)
    return keys
}
export class PetTrackingCatalog {
    constructor(tables, world = new WorldObjectCatalog(tables)) {
        this.tables = tables
        this.world = world
        this.source = currentPetTrackingSources(tables)
        this.groups = new Map(
            tables.get('world_enemy_group').map((row) => [
                row.id,
                {
                    appear: row.appearCondition,
                    slots: String(row.enemyList ?? '')
                        .split('|')
                        .filter(Boolean)
                        .map(Number),
                },
            ]),
        )
        this.random = new Map(
            tables.get('world_enemy_group_random').map((row) => [
                row.id,
                {
                    common: row.commonCondition,
                    normal: pool(row.enemyGroupRandom),
                    completed: pool(row.conditionCompleteEnemyGroup),
                },
            ]),
        )
        const manifest = tableExportManifest(tables)
        this.maps = new Set([...this.source.maps].filter((id) => !manifest || manifest.names.has('worldmap_' + id)))
        // ResolveTrackKiboMapAreaId and PageBigMap need a renderable world
        // area for remote targets. Type 1 alone also includes test scenes.
        this.remoteMaps = new Set(
            tables
                .get('world_area')
                .filter((area) => area.areaMap && area.mapSize)
                .map((area) => area.sceneId),
        )
        this.byPet = new Map()
        for (const map of this.maps) {
            // A complete manifest may omit a non-shipped worldmap. A declared
            // but missing/corrupt file must propagate, never become an empty map.
            const rows = world.get('worldmap_' + map)
            for (const row of rows) {
                // Local integrity boundary inherited from WorldObjectCatalog.object;
                // aliases with another row cityId are not yet supported here.
                if (row.cityId !== map || row.referObject || row.isstory === 1) continue
                const spawner = world.find('world_spawner', row.spawnerId)
                if (![50, 51].includes(spawner?.objectType)) continue
                const groupIds =
                    spawner.objectType === 50
                        ? [row.expandId]
                        : [
                              ...new Set([
                                  ...(this.random.get(row.expandId)?.normal ?? []),
                                  ...(this.random.get(row.expandId)?.completed ?? []),
                              ]),
                          ]
                const species = new Set(
                    groupIds.flatMap((id) =>
                        (this.groups.get(id)?.slots ?? [])
                            .map((id) => this.source.packs.get(id))
                            .filter((pack) => catchable(this.source, pack))
                            .map((p) => p.pet),
                    ),
                )
                for (const pet of species) {
                    if (!this.byPet.has(pet)) this.byPet.set(pet, [])
                    this.byPet.get(pet).push({ map, row, spawner })
                }
            }
        }
    }
    targets(state, pet, now) {
        const result = []
        const currentMap = state.world.map_id
        const candidates = new Map()
        for (const site of this.byPet.get(pet) ?? []) {
            if (site.map === currentMap || this.remoteMaps.has(site.map))
                candidates.set(site.map + ':' + site.row.id, site)
        }
        // Actual dynamic/special snapshots can select a different pool or pack.
        // The response still requires a real TDWorldmap object for the consumer.
        const records = worldView(state) ?? {}
        for (const key of trackingKeys(records)) {
            const expand = records[key]?.expand_data
            if (!expand?.battle_group?.monsters && !expand?.random_battle_group?.monsters) continue
            const [map, id] = key.split(':').map(Number)
            if (!this.maps.has(map) || (map !== currentMap && !this.remoteMaps.has(map))) continue
            const row = this.world.find('worldmap_' + map, id)
            if (!row || row.cityId !== map || row.referObject || row.isstory === 1) continue
            const dynamic = expand.dynamic_obj
            const spawner = this.world.find('world_spawner', dynamic?.spawner_id || row.spawnerId)
            if (![50, 51].includes(spawner?.objectType)) continue
            candidates.set(key, {
                map,
                row: dynamic?.expand_id ? { ...row, expandId: dynamic.expand_id } : row,
                spawner,
            })
        }
        for (const candidate of candidates.values()) {
            const { map, row, spawner } = candidate,
                record = records[map + ':' + row.id]
            if (!visible(row, record, state, map, this.tables)) continue
            let group =
                spawner.objectType === 50 ? record?.expand_data?.battle_group : record?.expand_data?.random_battle_group
            let groupId = row.expandId
            if (spawner.objectType === 51) {
                const managed = managedRandomHabitat(this.tables, row.expandId, record)
                // The current scene may have locked its previous period for combat.
                if (managed && map === state.world.map_id) groupId = managed.groupId
                else {
                    const random = this.random.get(row.expandId)
                    // A habitat probability is not an actual spawned selection.
                    const completed = random?.common
                        ? condition(
                              random.common,
                              state,
                              {
                                  map_id: map,
                                  obj_id: row.id,
                                  field: 'commonCondition',
                                  random_id: row.expandId,
                              },
                              this.tables,
                          )
                        : false
                    if (completed === undefined) continue
                    if (managed) group = remoteHabitatGroup(this.tables, managed, completed, state.world.weather ?? 0)
                    const allowed = completed && random.completed.size ? random.completed : random?.normal
                    groupId = group?.record_group_id
                    if (!allowed?.has(groupId)) continue
                }
            }
            // 9103/38 publishes active visible groups with a future refresh time.
            if (record?.next_time > now && !(record.active === true && group?.world_indexes?.length)) continue
            const definition = this.groups.get(groupId)
            if (!definition) continue
            // Nonzero scalar group appearance rules have no proven server predicate.
            // An actual live snapshot is required rather than exposing a potential habitat.
            if (definition.appear && !group?.monsters?.length) continue
            for (let slot = 0; slot < definition.slots.length; slot++) {
                if (group?.world_indexes && !group.world_indexes.includes(slot)) continue
                const entry = group?.monsters?.find((m, i) => (m.obj_key?.obj_index ?? i) === slot)
                // Do not fill missing slots. Only an explicitly visible placeholder
                // can recover its identity from the configured pack.
                if (group?.monsters && !entry) continue
                const monster = isEnemySlotPlaceholder(entry) ? undefined : entry
                if (entry && !monster && !group.world_indexes?.includes(slot)) continue
                const pack = this.source.packs.get(monster?.enemy_pack ?? definition.slots[slot])
                if (!catchable(this.source, pack) || pack.pet !== pet) continue
                const id = uuid(row.id, slot)
                // The current catch resolver decodes normal-world type3 IDs.
                // Do not advertise an actual snapshot with an unsupported identity.
                if (monster?.uid && String(monster.uid) !== id) continue
                if (currentCaptureResult(state, id, map)) continue
                const runtime = state.combat?.map_id === map ? combatEntityView(state.combat, id) : null
                if (
                    runtime?.captured ||
                    (runtime?.hp ?? monster?.hp) === 0 ||
                    (runtime?.alive_state ?? monster?.alive_state ?? 0) !== 0
                )
                    continue
                if (trackingDeathBlocks(state, map, id, monster?.enemy_pack ?? definition.slots[slot])) continue
                const moving =
                    String(row.expandParams ?? '').includes('specialRandomBornPos') ||
                    String(spawner.expandParams ?? '').includes('specialRandomBornPos')
                const pos =
                    runtime?.pos ??
                    monster?.move?.pos ??
                    record?.pos ??
                    (!moving ? this.world.object(map, row.id).pos : null)
                if (!position(pos)) continue
                result.push({ map_id: map, obj_id: row.id, pos: { ...pos }, slot })
            }
        }
        return result
    }
}
export function trackPet(c, request) {
    ensure(uint(request.pet_id) && uint(request.ts), 'Invalid pet tracking species or timestamp', ErrorCode.ParamError)
    const { pets } = currentPetTrackingSources(c.tables)
    ensure(pets.has(request.pet_id), 'Pet tracking species configuration does not exist', ErrorCode.PetConfNotExist)
    let targets = []
    if (pets.get(request.pet_id) === 1) {
        if (!models.has(c.tables)) models.set(c.tables, new PetTrackingCatalog(c.tables))
        targets = models.get(c.tables).targets(c.state, request.pet_id, c.now)
    }
    // Local selection policy: nearest eligible current-map target, then stable
    // map/object/slot order. The wire carries no client origin or search mode.
    const origin = c.state.world.pos
    const distance = (t) =>
        t.map_id === c.state.world.map_id && position(origin)
            ? ['x', 'y', 'z'].reduce((v, k) => v + (t.pos[k] - origin[k]) ** 2, 0)
            : Infinity
    targets.sort(
        (a, b) =>
            Number(b.map_id === c.state.world.map_id) - Number(a.map_id === c.state.world.map_id) ||
            distance(a) - distance(b) ||
            a.map_id - b.map_id ||
            a.obj_id - b.obj_id ||
            a.slot - b.slot,
    )
    const found = targets[0]
    c.push(
        'CSProtoTrackPetRsp',
        found ? { map_id: found.map_id, obj_id: found.obj_id, pos: found.pos, ts: request.ts } : { ts: request.ts },
    )
    return {}
}
export function recordTrackingDeath(tables, state, value, now) {
    if (
        value.captured ||
        Number(BigInt(value.uuid) >> 56n) !== 3 ||
        tables.find('world_city', state.world.map_id)?.type !== 1
    )
        return false
    const source = currentPetTrackingSources(tables)
    if (!catchable(source, source.packs.get(value.pack_id)) || currentCaptureResult(state, value.uuid)) return false
    const map = state.world.map_id,
        previous = state.petTrackingDeaths?.[map]?.[value.uuid],
        identity = trackingSpawnIdentity(state, value.uuid, value.pack_id)
    if (previous && !supersedesTrackingDeath(previous, identity)) return false
    // Deferred combat drafts borrow unmodified player branches: clone both levels
    // only on actual death, keeping parent state intact if packet encoding fails.
    state.petTrackingDeaths = {
        ...state.petTrackingDeaths,
        [map]: {
            ...state.petTrackingDeaths?.[map],
            [value.uuid]: {
                time: now,
                object_id: value.object_id,
                slot: value.slot,
                pack_id: value.pack_id,
                ...(identity ? { spawn_scope: identity.scope } : {}),
            },
        },
    }
    return true
}
