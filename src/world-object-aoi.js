import { playableEnemyScope } from './playable-enemy-attempts.js'
import { randomHabitatActorScope, inactiveRandomHabitatGroup } from './world-random-habitats.js'
import { worldView } from './world-object-draft.js'
import { readDraftField, sealSceneRows, trackedRows } from './dirty-rows.js'
import { inactiveWorldEnemyRespawnGroup } from './world-enemy-respawn-state.js'
import { pushEnemyBattleInfo } from './combat-hp-wire.js'
import { currentCaptureResult, clearSupersededCaptureTombstone } from './pet-capture-scope.js'
import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { WorldObjectCatalog } from './world-objects.js'
import { worldSearchVisible } from './world-search-visible.js'
import { enemyDefinition } from './enemy-state.js'
import { wildSlotAppearance } from './world-enemy-appearance.js'
import { serverBreakSnapshot } from './combat-break.js'
import { breakCombineSnapshot } from './combat-break-combine.js'
import { combatState } from './combat-state.js'
import {
    activateCombatGroup,
    applyEnemyPresentations,
    combatEnemyRoot,
    combatEntityView,
    rememberCombatEnemyPresentation,
} from './combat-enemy-lifecycle.js'
import { inactiveCampaignEnemyGroup } from './inactive-campaign-enemies.js'
import { abyssTables } from './abyss-catalog.js'
import { activeTaskWorldBattleSource } from './task-world-battle-source.js'
import { worldCondition } from './handlers/world-objects.js'
import { worldBossDailyExhausted, worldBossQuotaResetAt, publishWorldBossDaily } from './world-boss-daily.js'
import { ownedBossRespawn, bossRespawnAvailableAt } from './world-boss-respawn-state.js'
import { skillPositionSnapshot } from './skill-position-state.js'
import { isCultTrialPreloadGroup, isCompletedCultTrialGroup } from './cult-trial.js'

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const valid = (condition, text) => ensure(condition, text, ErrorCode.GameConfig)
const catalogs = new WeakMap()
const bornCatalogs = new WeakMap()
function monsterBornElements(tables, packId) {
    let cache = bornCatalogs.get(tables)
    if (!cache) bornCatalogs.set(tables, (cache = new Map()))
    if (!cache.has(packId)) {
        const pack = tables.find('enemy_pack', packId)
        ensure(pack, 'Monster birth pack is unavailable', ErrorCode.NoEnemyConf)
        // AI heroes initialize through their own hero path, not
        // AliveElementSystem.SyncMonsterElements(MonsterData).
        const ids =
            pack.specialCreateType === 1
                ? []
                : String(pack.bornElement ?? '')
                      .split('|')
                      .filter(Boolean)
                      .map(Number)
        valid(ids.every(positive), 'Monster born element configuration is malformed')
        cache.set(packId, [...new Set(ids)])
    }
    return cache.get(packId)
}
const catalog = (tables) => {
    let value = catalogs.get(tables)
    if (!value) catalogs.set(tables, (value = new WorldObjectCatalog(tables, tables.abyss_directory)))
    return value
}
const scopedTables = (tables, state) => (state.abyssRun?.map_id === state.world.map_id ? abyssTables(tables) : tables)
function identity(value) {
    const text = String(value)
    ensure(
        (typeof value !== 'number' || Number.isSafeInteger(value)) &&
            /^(0|[1-9]\d*)$/.test(text) &&
            BigInt(text) > 0n &&
            BigInt(text) <= 0xffffffffffffffffn,
        'Invalid world-object presence GUID',
        ErrorCode.InvalidArgument,
    )
    const id = BigInt(text)
    return {
        guid: text,
        kind: Number(id >> 56n),
        index: Number((id >> 32n) & 0xffffffn),
        objectId: Number(id & 0xffffffffn),
    }
}
function connectionHash(token) {
    valid(
        typeof token === 'string' && token.length > 0 && token.length <= 256,
        'World-object connection identity is unavailable',
    )
    return createHash('sha256').update(token).digest('hex')
}
function inspectLedger(value) {
    valid(
        object(value) &&
            value.version === 1 &&
            /^[a-f0-9]{64}$/.test(value.connection_hash) &&
            object(value.agents) &&
            (value.scene === null ||
                (object(value.scene) && positive(value.scene.map_id) && positive(value.scene.runtime_epoch))),
        'World-object presence ledger is malformed',
    )
    for (const [id, receipt] of Object.entries(value.agents)) {
        valid(
            /^[1-9]\d*$/.test(id) && BigInt(id) <= 0xffffffffffffffffn,
            'World-object presence receipt identity is malformed',
        )
        valid(
            object(receipt) &&
                typeof receipt.active === 'boolean' &&
                typeof receipt.source_key === 'string' &&
                receipt.source_key.length > 0 &&
                receipt.source_key.length <= 512,
            'World-object presence receipt is malformed',
        )
        const kind = Number(BigInt(id) >> 56n)
        if ([3, 4, 7].includes(kind))
            valid(
                /^enemy:[1-9]\d*:[1-9]\d*$/.test(receipt.source_key) ||
                    (!receipt.active && receipt.source_key === 'cleanup-without-admission'),
                'World enemy presence source receipt is malformed',
            )
        else {
            let source
            try {
                source = JSON.parse(receipt.source_key)
            } catch {
                valid(false, 'World-item presence source receipt is malformed')
            }
            valid(
                [6, 26].includes(kind) &&
                    Array.isArray(source) &&
                    source[0] === kind &&
                    source.every(uint) &&
                    (kind === 6
                        ? source.length === 5 && positive(source[1]) && positive(source[2]) && positive(source[3])
                        : source.length === 4 && positive(source[1])),
                'World-item presence source receipt is malformed',
            )
        }
    }
}
// Connection/scene presentation leases are deliberately separate from combat
// HP, kills, capture receipts and terminal generations. Never store the token.
export function resetWorldObjectAoiSession(state, token) {
    if (state.worldObjectAoi !== undefined) inspectLedger(state.worldObjectAoi)
    const previous = state.worldObjectAoi
    // A new connection releases active leases, not logical source receipts.
    state.worldObjectAoi = {
        version: 1,
        connection_hash: connectionHash(token),
        scene: previous?.scene ?? null,
        agents: Object.fromEntries(
            Object.entries(previous?.agents ?? {}).map(([id, receipt]) => [id, { ...receipt, active: false }]),
        ),
    }
}
function leaseView(state) {
    const view = readDraftField(state, 'worldObjectAoi')
    return trackedRows(view?.agents) ? view : state.worldObjectAoi
}
function ledger(c, battle) {
    if (readDraftField(c.state, 'worldObjectAoi') === undefined) resetWorldObjectAoiSession(c.state, c.combatSessionId)
    const previous = leaseView(c.state)
    inspectLedger(previous)
    ensure(
        previous.connection_hash === connectionHash(c.combatSessionId),
        'World-object presence belongs to a previous connection',
        ErrorCode.InvalidTarget,
    )
    const scene =
        battle?.map_id === c.state.world.map_id && positive(battle.runtimeEpoch)
            ? { map_id: battle.map_id, runtime_epoch: battle.runtimeEpoch }
            : null
    const same = previous.scene?.map_id === scene?.map_id && previous.scene?.runtime_epoch === scene?.runtime_epoch
    const next = { ...previous, scene, agents: same ? { ...previous.agents } : {} }
    c.state.worldObjectAoi = next
    return { next, base: same ? previous.agents : undefined }
}
// Read-only admission query for visual relays; never initialize actor state.
export function worldObjectAoiLeaseState(state, value, token) {
    const id = identity(value),
        leases = leaseView(state)
    if (leases === undefined) return { known: false, active: false }
    inspectLedger(leases)
    const receipt = leases.agents[id.guid],
        battle = state.combat
    if (
        !receipt ||
        leases.scene?.map_id !== state.world.map_id ||
        battle?.map_id !== state.world.map_id ||
        leases.scene?.runtime_epoch !== battle.runtimeEpoch
    )
        return { known: false, active: false }
    if ([3, 4, 7].includes(id.kind)) {
        const activation = battle.enemyActivations?.[combatEnemyRoot(id.guid)]
        if (!activation || receipt.source_key !== `enemy:${activation.generation}:${activation.packIds[id.index]}`)
            return { known: false, active: false }
        if (!activation.active) return { known: true, active: false }
    } else if (id.kind === 6) {
        const run = state.playableRuns?.[id.objectId],
            source = JSON.parse(receipt.source_key)
        if (!run || run.map_id !== state.world.map_id || ![1, 2].includes(run.status))
            return { known: true, active: false }
        if (
            !Array.isArray(source) ||
            source[0] !== 6 ||
            source[1] !== id.objectId ||
            source[2] !== id.index ||
            source[4] !== run.time
        )
            return { known: false, active: false }
    } else if (id.kind === 26) {
        const dynamic = state.worldObjects?.[state.world.map_id + ':' + id.objectId]?.expand_data?.dynamic_obj
        if (
            dynamic &&
            receipt.source_key !==
                JSON.stringify([26, dynamic.spawner_id, dynamic.expand_id ?? 0, dynamic.refresh_id ?? 0])
        )
            return { known: false, active: false }
    }
    return { known: true, active: receipt.active && leases.connection_hash === connectionHash(token) }
}
function requestIds(values) {
    ensure(
        Array.isArray(values) && values.length > 0 && values.length <= 1024,
        'Invalid world-object presence batch',
        ErrorCode.InvalidArgument,
    )
    const ids = values.map(identity)
    ensure(
        new Set(ids.map((id) => id.guid)).size === ids.length,
        'Duplicate world-object presence GUID',
        ErrorCode.InvalidArgument,
    )
    return ids
}

// WorldObjectDefine (0600b306) resolves object type before the basic type
// fallback in ProduceWorldUnit (0603a75d). Keep 311 for the old nest class.
// FireworksItem and RebornDoor derive from WorldItem; party units do not.
const itemOverrides = new Set([20, 601])
const otherOverrides = new Set([
    50, 53, 51, 52, 12, 302, 74, 308, 307, 70, 71, 305, 301, 14, 310, 311, 251, 252, 253, 110, 114, 112, 113, 111, 117,
    118, 119, 120, 122, 123, 116, 19, 164, 36, 82, 500, 600, 150, 151, 152, 153,
])
export function worldItemServerSpawner(tables, spawnerId) {
    const spawner = tables.find('world_spawner', spawnerId)
    ensure(spawner, 'World-object presence spawner is missing', ErrorCode.SpawnerConfIsNull)
    valid(uint(spawner.objectType) && uint(spawner.basicType), 'World-object presence spawner class is malformed')
    return itemOverrides.has(spawner.objectType) || (!otherOverrides.has(spawner.objectType) && spawner.basicType === 2)
}
export const isCurrentDynamicWorldObjectId = (objectId) =>
    positive(objectId) && objectId >= 10000000 && objectId <= 99999999
function validDynamicWorldPresence(dynamic, pos) {
    return (
        object(dynamic) &&
        positive(dynamic.spawner_id) &&
        uint(dynamic.expand_id ?? 0) &&
        object(pos) &&
        ['x', 'y', 'z'].every((axis) => Number.isFinite(pos[axis]))
    )
}
// Search and discovery can use the same live egg without rolling its reward.
export function isActiveDynamicEgg(tables, map, key, record) {
    const dynamic = record?.expand_data?.dynamic_obj
    return (
        !!dynamic &&
        isCurrentDynamicWorldObjectId(record.obj_id) &&
        key === map + ':' + record.obj_id &&
        record.active === true &&
        !record.complete &&
        !record.claims?.complete &&
        !record.claims?.wild_egg_v1 &&
        validDynamicWorldPresence(dynamic, record.pos) &&
        tables.find('world_spawner', dynamic.spawner_id)?.objectType === 31 &&
        worldItemServerSpawner(tables, dynamic.spawner_id)
    )
}
function worldSource(tables, state, objectId, deleting) {
    const map = state.world.map_id,
        world = catalog(tables),
        record = worldView(state)?.[map + ':' + objectId]
    const dynamic = record?.expand_data?.dynamic_obj
    if (dynamic) {
        // Current TDWorldmapTable.IsDynamicObject06024b4b and
        // MapService.ApplyDynamicWorldObject06028894 admit only this range.
        // Remote9199 transport retains its separate typed-snapshot contract.
        ensure(
            isCurrentDynamicWorldObjectId(objectId),
            'World-object identity is outside the current dynamic range',
            ErrorCode.InvalidTarget,
        )
        valid(validDynamicWorldPresence(dynamic, record.pos), 'Saved dynamic world-object presence is malformed')
        ensure(
            deleting || (record.active === true && record.complete !== true),
            'Dynamic world object is not available',
            ErrorCode.InvalidTarget,
        )
        return {
            row: { id: objectId, cityId: map },
            spawner: world.find('world_spawner', dynamic.spawner_id),
            record,
            pos: record.pos,
        }
    }
    const result = world.object(map, objectId)
    const activation = state.combat?.enemyActivations?.[((3n << 56n) | BigInt(objectId)).toString()]
    ensure(
        deleting ||
            worldSearchVisible(result.row, record, state, { tables }) ||
            (activeTaskWorldBattleSource(tables, state, result.row) &&
                worldSearchVisible({ ...result.row, initStatus: 0 }, record, state, { tables })) ||
            (activation?.sourceKind === 'explicit' && activation.active),
        'World object is not available',
        ErrorCode.InvalidTarget,
    )
    return { ...result, record }
}

export function worldItemInteractionSource(tables, state, objectId) {
    ensure(!state.sharedTeamRun, 'Shared dynamic pickup is deferred', ErrorCode.FunctionClosed)
    const sources = scopedTables(tables, state),
        saved = state.worldObjects?.[`${state.world.map_id}:${objectId}`]
    // WorldObjExist is the current official "物件不存在" prompt despite its name.
    ensure(
        saved?.complete === true || saved?.active === true,
        'Dynamic pickup source is not available',
        ErrorCode.WorldObjExist,
    )
    const source = worldSource(sources, state, objectId, saved?.complete === true)
    // A completed, known identity is resolvable only for an idempotent receipt;
    // an unfinished dynamic object must still be active in this current map.
    valid(source.record?.obj_id === objectId, 'Dynamic pickup source identity is malformed')
    ensure(source.spawner, 'Dynamic pickup spawner is unavailable', ErrorCode.SpawnerConfIsNull)
    ensure(
        worldItemServerSpawner(sources, source.spawner.id),
        'Dynamic pickup source does not own a world-item component',
        ErrorCode.InvalidTarget,
    )
    return source
}
function requireEnemySource(c, id, deleting = false, definition = undefined) {
    const tables = scopedTables(c.tables, c.state)
    if (id.kind === 3) worldSource(tables, c.state, id.objectId, deleting)
    definition ??= enemyDefinition(c.tables, c.state, id.guid, c.fixedSpawns)
    ensure(
        definition && !definition.npc_duel,
        'World enemy is not in the current declared roster',
        ErrorCode.InvalidTarget,
    )
    ensure(
        deleting ||
            (!inactiveCampaignEnemyGroup(c.tables, c.state, id.guid) && !currentCaptureResult(c.state, id.guid)),
        'World enemy is not currently available',
        ErrorCode.InvalidTarget,
    )
    return definition
}
// Capture already resolves the configured member. Reuse the same current
// logical admission as creation, including task and dynamic sources; AOI
// presentation leases alone neither permit nor forbid a delayed result.
export function worldEnemySourceAvailable(c, value, definition, { allowReleased = false } = {}) {
    const id = identity(value)
    if (![3, 4, 7].includes(id.kind)) return false
    try {
        definition = requireEnemySource(c, id, false, definition)
        const life = c.state.combat?.map_id === c.state.world.map_id ? combatEntityView(c.state.combat, id.guid) : null
        if (life?.hp === 0 && life.alive_state === 1 && !life.captured && life.pack_id === definition.pack_id)
            return false
        const record = worldView(c.state)?.[`${c.state.world.map_id}:${id.objectId}`]
        if (
            id.kind === 3 &&
            record?.claims?.random_habitat &&
            !record.expand_data.random_battle_group.world_indexes.includes(id.index)
        ) {
            // A battle-only member is a legitimate create request, but it
            // cannot be aimed at before its own actual actor admission. The
            // selected roster alone must not create a phantom capture target.
            const scope = randomHabitatActorScope(c, id.guid)
            if (!scope || !c.combatSessionId) return false
            const admission = worldObjectAoiLeaseState(c.state, id.guid, c.combatSessionId),
                presence = c.state.worldObjectAoi,
                lease = presence?.agents?.[id.guid]
            // A delayed real catch result may follow its actor's AOI release;
            // require the issued current admission, not continued visibility.
            if (
                !(allowReleased ? admission.known : admission.active) ||
                presence?.connection_hash !== connectionHash(c.combatSessionId) ||
                lease?.habitat_scope?.scene_epoch !== scope.scene_epoch ||
                lease.habitat_scope.habitat_generation !== scope.habitat_generation
            )
                return false
        }
        return true
    } catch (error) {
        if (error.code === ErrorCode.InvalidTarget) return false
        throw error
    }
}
function describe(c, id, deleting = false) {
    ensure(
        [3, 4, 7, 26, 6].includes(id.kind),
        'GUID is not a current world-object presence source',
        ErrorCode.InvalidTarget,
    )
    const tables = scopedTables(c.tables, c.state)
    if ([3, 4, 7].includes(id.kind)) {
        const definition = requireEnemySource(c, id, deleting)
        return { ...id, definition, objId: id.objectId, agentType: 4 }
    }
    if (id.kind === 26) {
        ensure(id.index === 0, 'World-map item presence index must be zero', ErrorCode.InvalidTarget)
        const source = worldSource(tables, c.state, id.objectId, deleting)
        ensure(
            source.spawner && worldItemServerSpawner(tables, source.spawner.id),
            'World-map source does not own a server-item component',
            ErrorCode.InvalidTarget,
        )
        return {
            ...id,
            objId: id.objectId,
            agentType: 8,
            sourceKey: JSON.stringify([
                26,
                source.spawner.id,
                source.record?.expand_data?.dynamic_obj?.expand_id ?? source.row.expandId ?? 0,
                source.record?.expand_data?.dynamic_obj?.refresh_id ?? 0,
            ]),
        }
    }
    const run = c.state.playableRuns?.[id.objectId]
    // The playable_object primary key packs (playableId, objectId) in two
    // uint32 halves, in the opposite order to the kind-6 agent GUID.
    const key = id.objectId * 0x100000000 + id.index
    const row = Number.isSafeInteger(key) && c.tables.find('playable_object', key)
    ensure(
        id.index > 0 &&
            row?.playableId === id.objectId &&
            row.objectId === id.index &&
            c.tables.find('playable', id.objectId) &&
            worldItemServerSpawner(c.tables, row.spawnerId),
        'Playable item is not in its current declared object catalog',
        ErrorCode.InvalidTarget,
    )
    ensure(
        deleting || (run?.map_id === c.state.world.map_id && [1, 2].includes(run.status)),
        'Playable item has no active admitted run',
        ErrorCode.InvalidTarget,
    )
    // No world-map anchor is carried by this GUID. Agent8's current Populate
    // path retains entityGuid even with obj_id0; RefreshPlayableItem binds the
    // registered owner by that full GUID. Do not refresh an unrelated map ID.
    valid(deleting || positive(run.time), 'Playable item admission time is malformed')
    return {
        ...id,
        objId: 0,
        agentType: 8,
        sourceKey: JSON.stringify([6, id.objectId, id.index, row.spawnerId, run?.time ?? 0]),
    }
}
function enemyAdmission(c, descriptor, battle) {
    const id = descriptor.guid,
        root = combatEnemyRoot(id),
        definition = descriptor.definition
    const current = battle.enemyActivations?.[root]
    ensure(current?.active !== false, 'Enemy group is not active', ErrorCode.InvalidTarget)
    const count = definition.group_size
    valid(positive(count) && count <= 256, 'World enemy roster size is malformed')
    const packIds = Array.from(
        { length: count },
        (_, slot) =>
            enemyDefinition(c.tables, c.state, (BigInt(root) | (BigInt(slot) << 32n)).toString(), c.fixedSpawns)
                ?.pack_id,
    )
    valid(packIds.every(positive), 'World enemy roster is incomplete')
    let scopeKey = current?.scopeKey,
        sourceKind = current?.sourceKind ?? 'explicit',
        activatedAtMs = current ? c.now * 1000 : 0
    if (!current || current.sourceKind !== 'explicit') {
        if (descriptor.kind === 3) {
            scopeKey = `runtime:${battle.runtimeEpoch}:world:${battle.map_id}:${root}`
            sourceKind = 'runtime'
            activatedAtMs = battle.runtimeActivatedAtMs
        }
        if (descriptor.kind === 4 && definition.activation_source) {
            const source = definition.activation_source
            scopeKey = `task:${source.task_id}:${source.task_epoch}:${source.owner_kind}:${source.owner_id}:${battle.map_id}:${root}`
            sourceKind = 'task'
        }
        if (descriptor.kind === 7) {
            for (const [key, entry] of Object.entries(c.state.playableEnemies ?? {})) {
                const source = entry.entities?.find((entity) => entity.uuid === id)
                if (!key.startsWith(battle.map_id + ':') || !source || source.container !== descriptor.objectId)
                    continue
                valid(
                    positive(entry.created_at) &&
                        typeof entry.config_fingerprint === 'string' &&
                        entry.config_fingerprint.length > 0,
                    'Playable enemy activation source is malformed',
                )
                scopeKey = playableEnemyScope(key, source, entry)
                sourceKind = 'playable'
                activatedAtMs = entry.created_at * 1000
                break
            }
        }
    }
    valid(typeof scopeKey === 'string' && scopeKey.length > 0, 'World enemy activation source is unavailable')
    const sameActivation =
        current &&
        current.scopeKey === scopeKey &&
        current.sourceKind === sourceKind &&
        Array.isArray(current.packIds) &&
        current.packIds.length === packIds.length &&
        current.packIds.every((pack, slot) => pack === packIds[slot]) &&
        !packIds.some((pack, slot) => {
            const member = (BigInt(root) | (BigInt(slot) << 32n)).toString()
            return [battle.entities[member], battle.enemyTerminals?.[member]].some(
                (entity) => positive(entity?.pack_id) && entity.pack_id !== pack,
            )
        })
    return { root, packIds, current, scopeKey, sourceKind, activatedAtMs, sameActivation }
}
function prepareEnemy(c, descriptor, battle, prepared) {
    if (descriptor.cultPreload) {
        const entity = combatEntityView(battle, descriptor.guid),
            activation = battle.enemyActivations?.[combatEnemyRoot(descriptor.guid)]
        valid(
            activation?.active === false && entity?.pack_id === descriptor.definition.pack_id && positive(entity.hp),
            'Cultivation preload source is not an initialized dormant enemy',
        )
        return entity
    }
    const id = descriptor.guid,
        definition = descriptor.definition
    // Resolve and activate a 9160 roster once, not once per slot.
    const admitted = prepared?.get(combatEnemyRoot(id))
    if (!admitted) {
        const { root, packIds, current, scopeKey, sourceKind, activatedAtMs, sameActivation } = enemyAdmission(
            c,
            descriptor,
            battle,
        )
        // A repeated lease is not a roster projection/rebuild. Avoid needless
        // terminal rehydration into the512-entry mutation cache on simple reentry.
        if (!sameActivation)
            activateCombatGroup(c.state, {
                root,
                scopeKey,
                packIds,
                active: true,
                activatedAtMs,
                adoptExisting: !current,
                sourceKind,
            })
        prepared?.set(root, packIds)
    } else valid(admitted[descriptor.index] === definition.pack_id, 'Inconsistent enemy slot')
    const cached = combatEntityView(battle, id)
    valid(!cached || cached.pack_id === definition.pack_id, 'World enemy cached source identity is unavailable')
    const entity = cached ?? {
        uuid: id,
        ...definition,
        hp: definition.max_hp,
        sp: 0,
        alive_state: 0,
        updated_at: c.now,
    }
    valid(
        uint(entity.hp) && uint(entity.sp ?? 0) && [0, 1].includes(entity.alive_state ?? (entity.hp ? 0 : 1)),
        'World enemy cached life state is malformed',
    )
    // Pure appearances must not fill the bounded mutation cache and evict
    // accepted partial HP. Actual combat owns all HP/death cache writes.
    return entity
}

function describeCreation(c, id) {
    if (id.kind === 3 && isCompletedCultTrialGroup(c.tables, c.state, id.objectId)) {
        // Native creation batches may arrive after the authoritative final
        // death. Drain only a declared completed wave and valid member slot;
        // no lease, Appear or resurrection is issued for that old incarnation.
        describe(c, id, true)
        return null
    }
    if (id.kind === 3 && isCultTrialPreloadGroup(c.tables, c.state, id.objectId)) {
        // Native creation can precede9509, or the last buffered death report
        // for the previous wave. Admit only the exact immediate next roster;
        // its logical activation stays dormant until authoritative completion.
        return { ...describe(c, id, true), cultPreload: true }
    }
    if (id.kind === 3 && inactiveWorldEnemyRespawnGroup(c.tables, c.state, id.guid)) return null
    if (id.kind === 3 && inactiveRandomHabitatGroup(c.tables, c.state, id.guid)) return null
    try {
        return describe(c, id)
    } catch (error) {
        if (error.code !== ErrorCode.InvalidTarget || id.kind !== 3) throw error
        if (currentCaptureResult(c.state, id.guid)) {
            // A retry for this already collected incarnation has no actor to
            // admit. Validate its declared roster, then drain the native batch.
            describe(c, id, true)
            return null
        }
        if (c.state.worldBossRespawns?.entries?.[`${c.state.world.map_id}:${id.objectId}`]?.phase === 'cooling') {
            const descriptor = describe(c, id, true),
                definition = descriptor.definition
            if (
                ownedBossRespawn(
                    c.tables,
                    c.state,
                    c.state.world.map_id,
                    id.objectId,
                    definition.pack_id,
                    definition.config_id,
                )
            )
                return descriptor
        }
        const tables = scopedTables(c.tables, c.state),
            row = catalog(tables).find('worldmap_' + c.state.world.map_id, id.objectId)
        const campaign = c.state.storyCampaign,
            record = worldView(c.state)?.[c.state.world.map_id + ':' + id.objectId]
        if (
            campaign?.status === 2 &&
            campaign.map_id === c.state.world.map_id &&
            campaign.task_ids?.length &&
            record?.active === false &&
            row?.initStatus === 1 &&
            inactiveCampaignEnemyGroup(tables, c.state, id.guid)
        ) {
            // Native AOI batches can still contain dormant static groups in a
            // task scene. A successful empty entry grants no actor/agent and
            // leaves the task-owned group and its later activation untouched.
            // Validate the exact current source and slot before draining it.
            describe(c, id, true)
            return null
        }
        if (!row?.disappearCond || activeTaskWorldBattleSource(tables, c.state, row)) throw error
        let retired
        try {
            retired =
                worldCondition(row.appearCond, c.state, tables) && worldCondition(row.disappearCond, c.state, tables)
        } catch (conditionError) {
            if (![ErrorCode.GameConfig, ErrorCode.FunctionClosed].includes(conditionError.code)) throw conditionError
            throw error
        }
        if (!retired) throw error
        // Validate the current static source, full roster and requested slot.
        // A vanished phase is not permission to swallow unknown/broken data.
        const descriptor = describe(c, id, true)
        valid(
            positive(descriptor.definition?.max_hp) && positive(descriptor.definition?.level),
            'Retired world enemy definition is malformed',
        )
        // LOCAL no-admission/drain for a known expired phase. The current
        // manager clears its pending/inflight batch on success. Omitting this
        // entry does not affirmatively cancel an active EnemyUnit, so never
        // use it for an active target or fabricate an agent/Appear/Disappear.
        return null
    }
}

function clientCreateIdentity(c, r, allowZeroIndex = false) {
    ensure(
        positive(r.cli_seq) && (positive(r.obj_id) || (allowZeroIndex && r.obj_id === 0)),
        'Missing scene creation identity',
        ErrorCode.InvalidArgument,
    )
    ensure(r.map_id === c.state.world.map_id, 'Creation request is not in current map', ErrorCode.NotInMap)
    ensure(!c.state.sharedTeamRun, 'Shared agent creation is not supported', ErrorCode.FunctionClosed)
}

// The client sends the map object ID or the local playable object ID, not
// the server's packed GUID. Only the existing admission path may grant it.
export function createClientWorldItem(c, r) {
    clientCreateIdentity(c, r)
    ensure(!r.task_id, 'Unexpected task owner on world item', ErrorCode.InvalidTarget)
    ensure(!r.play_id || r.obj_id <= 0xffffff, 'Invalid playable item slot', ErrorCode.InvalidArgument)
    const guid = r.play_id
        ? (6n << 56n) | (BigInt(r.obj_id) << 32n) | BigInt(r.play_id)
        : (26n << 56n) | BigInt(r.obj_id)
    const { objs } = createWorldObjectAoi(c, { objs: [String(guid)] }, r)
    return { cli_seq: r.cli_seq, uid: objs[0].agent_uid }
}

// 9160 identifies a group. Slots and unit IDs must come from the admitted
// world, current task binding or playable roster, never from a client count.
export function createClientMonster(c, r, playableRoster) {
    // EnemyGroupUnit uses a zero-based local group index only for playable monsters.
    clientCreateIdentity(c, r, positive(r.play_id))
    let units, groupId
    if (r.play_id) {
        ensure(!r.task_id, 'Ambiguous playable monster owner', ErrorCode.InvalidTarget)
        const run = c.state.playableRuns?.[r.play_id]
        const anchor = r.play_obj_id ?? 0
        if (anchor) worldSource(scopedTables(c.tables, c.state), c.state, anchor, false)
        else
            ensure(
                run?.map_id === r.map_id && [1, 2].includes(run.status),
                'No active playable for this monster',
                ErrorCode.PlayableNotStart,
            )
        const roster = playableRoster(c, { obj_id: anchor, play_id: r.play_id }, true)
        const members = roster.monster_info.monsters.filter((member) => member.index === r.obj_id)
        ensure(members.length, 'Monster group does not belong to playable', ErrorCode.InvalidTarget)
        groupId = members[0].enemy_group
        units = members.map((member) => member.uuid)
    } else {
        ensure(!r.play_obj_id, 'Unexpected playable anchor', ErrorCode.InvalidArgument)
        const root = ((r.task_id ? 4n : 3n) << 56n) | BigInt(r.obj_id)
        const source = {}
        const first = enemyDefinition(c.tables, c.state, String(root), null, source)
        groupId = source.groupId
        ensure(first && !first.npc_duel, 'Monster group unavailable', ErrorCode.InvalidTarget)
        if (r.task_id)
            ensure(
                first.activation_source?.task_id === r.task_id,
                'Monster belongs to another task',
                ErrorCode.InvalidTarget,
            )
        valid(positive(first.group_size) && first.group_size <= 256, 'Invalid monster group size')
        units = Array.from({ length: first.group_size }, (_, slot) => String(root | (BigInt(slot) << 32n)))
    }
    const { objs } = createWorldObjectAoi(c, { objs: units }, { ...r, groupId })
    return { cli_seq: r.cli_seq, uid: objs.map((o) => o.agent_uid) }
}

export function createWorldObjectAoi(c, request, clientRequest) {
    // Establish the authoritative runtime before checking capture tombstones.
    const battle = combatState(c.state, c.now)
    const ids = requestIds(request.objs)
    for (const id of ids) clearSupersededCaptureTombstone(c.state, id.guid)
    // Fixed spawns only. Keep the cache local to this creation batch.
    if (ids.some((row) => row.kind === 3)) c = { ...c, fixedSpawns: new Map() }
    const heldBosses = new Map()
    const descriptors = ids
        .map((id) => describeCreation(c, id))
        .filter((descriptor) => {
            if (!descriptor) return false
            const cooling =
                descriptor.kind === 3
                    ? ownedBossRespawn(
                          c.tables,
                          c.state,
                          c.state.world.map_id,
                          descriptor.objId,
                          descriptor.definition.pack_id,
                          descriptor.definition.config_id,
                      )
                    : null
            if (
                descriptor.kind !== 3 ||
                (!cooling &&
                    !worldBossDailyExhausted(
                        c.tables,
                        c.state,
                        c.state.world.map_id,
                        descriptor.definition,
                        c.now,
                        descriptor.objId,
                    ))
            )
                return true
            const old = combatEntityView(battle, descriptor.guid),
                admission = enemyAdmission(c, descriptor, battle),
                lease = worldObjectAoiLeaseState(c.state, descriptor.guid, c.combatSessionId)
            valid(
                old == null ||
                    (object(old) &&
                        positive(old.pack_id) &&
                        uint(old.hp) &&
                        uint(old.sp ?? 0) &&
                        [0, 1].includes(old.alive_state ?? (old.hp ? 0 : 1))),
                'World enemy cached life state is malformed',
            )
            // A same-source retry is not a new challenge. Preserve accepted HP,
            // dead caches and active leases; an empty success only drains a new
            // native pending batch and never fabricates an agent or death.
            if (lease.active && admission.sameActivation) return true
            if (
                old?.hp === 0 &&
                old.alive_state === 1 &&
                old.pack_id === descriptor.definition.pack_id &&
                (admission.sameActivation || !admission.current)
            )
                return true
            ensure(
                admission.packIds.length === 1 && descriptor.index === 0,
                'Multi-slot limited boss quota hold is not implemented',
                ErrorCode.FunctionClosed,
            )
            const record = worldView(c.state)?.[`${c.state.world.map_id}:${descriptor.objId}`]
            // Native queues inactive data only when next_time+10 > time. This is
            // a quota hold, not a new-life timer: primary records remain untouched.
            heldBosses.set(descriptor.objId, {
                ...structuredClone(
                    Object.fromEntries(
                        worldFields
                            .filter((field) => record?.[field] !== undefined)
                            .map((field) => [field, record[field]]),
                    ),
                ),
                obj_id: descriptor.objId,
                active: false,
                time: c.now,
                next_time: cooling
                    ? Math.max(c.now, bossRespawnAvailableAt(c.tables, c.state, cooling, c.now))
                    : worldBossQuotaResetAt(c.tables, c.now),
            })
            return false
        })
    if (heldBosses.size) publishWorldBossDaily(c, true, [...heldBosses.values()])
    if (!descriptors.length) return { objs: [] }
    const prepared = clientRequest && descriptors.length > 1 ? new Map() : undefined
    const { next: leases, base } = ledger(c, battle),
        presentations = {},
        objs = []
    for (const descriptor of descriptors) {
        const id = descriptor.guid,
            previous = leases.agents[id],
            priorEnemy = descriptor.definition ? combatEntityView(battle, id) : null
        // LOCAL deterministic agent identity: opaque on the wire, admitted
        // from the current source GUID. No official allocation counter claim.
        const data = { unit_id: id }
        let entity
        if (descriptor.definition) {
            entity = prepareEnemy(c, descriptor, battle, prepared)
            rememberCombatEnemyPresentation(c.state, id, descriptor.definition.pack_id, presentations)
            // The pending ACK is returned by the handler before these pushes.
            // HP/alive cache must precede Appear releasing the native waiter.
            const vital = {
                uuid: id,
                hp: entity.hp,
                sp: entity.sp ?? 0,
                alive_state: entity.alive_state ?? (entity.hp ? 0 : 1),
                final_blow_guid: entity.final_blow_guid ?? '0',
                reason: 0,
            }
            const projection = pushEnemyBattleInfo(c, { infos: [vital] })
            data.fobj_base_data = { hp: projection?.hp ?? entity.hp, sp: vital.sp }
            data.mon_base_data = {
                enemy_pack: descriptor.definition.pack_id,
                mob_cfg_id: descriptor.definition.config_id,
            }
            // 1.1 applies the appearance at this slot *after* the map
            // snapshot. Omitting special_type clears a previously visible variant.
            if (clientRequest) {
                data.mon_base_data.enemy_group_id = clientRequest.groupId
                if (descriptor.kind === 3) {
                    const look = wildSlotAppearance(c.tables, c.state, descriptor.definition)
                    if (look)
                        Object.assign(data.mon_base_data, {
                            special_type: look.special,
                            color: look.color,
                            colorful: look.colorful,
                        })
                }
            }
            // EntityService caches op11 config IDs separately from ordinary
            // add/delete instances. The normal (non-simulator) monster init
            // reads this list, and checks existence before injecting a buff.
            // No server-side instance UID or client report admission is made.
            data.element_infos = monsterBornElements(c.tables, descriptor.definition.pack_id).map((cfg_id) => ({
                op: 11,
                tar_id: id,
                buff: { cfg_id },
            }))
            // Official AOI includes the base/max snapshot even for a single
            // bar. SetMonsterBaseData stores it in the cold entity cache.
            // Keep10010 reserved for real phase initialization/transitions;
            // publishing this snapshot never replaces accepted current HP.
            data.mon_base_data.info = projection?.phase ?? {
                uuid: id,
                phase: 0,
                base_hp: descriptor.definition.max_hp,
                extra_hp: 0,
                max_hp: descriptor.definition.max_hp,
                from_id: '0',
            }
            const breakInfo = serverBreakSnapshot(c, id)
            if (breakInfo) data.mon_base_data.break_info = breakInfo
            const combineInfo = breakCombineSnapshot(c, id)
            if (combineInfo) data.mon_base_data.break_combine_attack_state = combineInfo
            const points = skillPositionSnapshot(c, id)
            if (points.length) data.skill_points = points
        }
        c.push('SCProtoObjAppearNtf', {
            map_id: c.state.world.map_id,
            agent_uid: id,
            agent_type: descriptor.agentType,
            obj: {
                obj_id: clientRequest?.obj_id ?? descriptor.objId,
                obj_type: descriptor.kind,
                ...(clientRequest
                    ? {
                          obj_index: descriptor.kind === 6 ? 0 : descriptor.index,
                          cli_battle_data: data,
                          task_id: clientRequest.task_id ?? 0,
                          play_id: clientRequest.play_id ?? 0,
                      }
                    : { obj_data: [{ obj_index: descriptor.index, cli_battle_data: data }] }),
            },
            ...(descriptor.definition ? { lv: descriptor.definition.level } : {}),
        })
        if (!entity || entity.hp > 0) c.push('SCProtoControlChangeByAddNtf', { agent_uid: id, cli_data: { uuid: id } })
        const sourceKey = descriptor.definition
            ? `enemy:${battle.enemyActivations[combatEnemyRoot(id)].generation}:${descriptor.definition.pack_id}`
            : descriptor.sourceKey
        // LOCAL first logical admission/source-generation flag. Reconnecting
        // or releasing an AOI lease alone cannot make a logical actor new.
        const is_new = previous ? previous.source_key !== sourceKey : descriptor.cultPreload || !priorEnemy
        const habitatScope = descriptor.definition ? randomHabitatActorScope(c, id) : undefined
        leases.agents[id] = {
            active: true,
            source_key: sourceKey,
            ...(clientRequest && descriptor.definition ? { client_monster: true } : {}),
            ...(habitatScope ? { habitat_scope: habitatScope } : {}),
        }
        objs.push({ guid: id, agent_uid: id, is_new })
    }
    // Receipts are scoped to this real runtime and finite admitted sources;
    // only active leases consume the local simultaneous-presence budget.
    valid(
        Object.values(leases.agents).filter((receipt) => receipt.active).length <= 8192,
        'World-object presence capacity is exhausted',
    )
    applyEnemyPresentations(c.state, presentations)
    sealSceneRows(
        base,
        leases.agents,
        objs.map((row) => row.guid),
    )
    return { objs }
}
export function deleteWorldObjectAoi(c, request) {
    const ids = requestIds(request.u64s),
        battle = c.state.combat?.map_id === c.state.world.map_id ? c.state.combat : null
    ensure(
        ids.every(
            (id) =>
                [3, 4, 7, 26, 6].includes(id.kind) &&
                (id.kind !== 26 || id.index === 0) &&
                (id.kind !== 6 || id.index > 0),
        ),
        'GUID is not a current world-object presence source',
        ErrorCode.InvalidTarget,
    )
    const previous = leaseView(c.state)
    if (previous === undefined) return {}
    inspectLedger(previous)
    ensure(
        previous.connection_hash === connectionHash(c.combatSessionId),
        'World-object presence belongs to a previous connection',
        ErrorCode.InvalidTarget,
    )
    const sameScene =
        previous.scene?.map_id === c.state.world.map_id && previous.scene?.runtime_epoch === battle?.runtimeEpoch
    let agents = previous.agents
    for (const id of ids) {
        const lease = agents[id.guid]
        // Current Native keeps its0.3s delete queue across scene leave. There
        // is no map/epoch in11237: release issued receipts, never look up old
        // cleanup GUIDs in the destination map or invent an unissued lease.
        if (!lease?.active) continue
        if (agents === previous.agents) agents = { ...agents }
        agents[id.guid] = { ...lease, active: false }
        if (sameScene) {
            c.push('SCProtoControlChangeByDelNtf', { agent_uid: id.guid })
            c.push('SCProtoObjDisappearNtf', { agent_uid: id.guid })
        }
    }
    if (agents !== previous.agents) {
        const changed = ids.filter(({ guid }) => agents[guid] !== previous.agents[guid]).map((row) => row.guid)
        c.state.worldObjectAoi = { ...previous, agents: sealSceneRows(previous.agents, agents, changed) }
    }
    return {}
}

const worldFields = [
    'obj_id',
    'active',
    'complete',
    'time',
    'next_time',
    'expand_data',
    'state_data',
    'last_reward_step',
    'pos',
    'across_day',
    'gm_level',
    'gm_dungeon_id',
    'gm_dungeon_group_idx',
]
export function validateDynamicWorldObject(tables, id, record) {
    const dynamic = record.expand_data.dynamic_obj
    valid(
        positive(id) &&
            record.obj_id === id &&
            object(dynamic) &&
            positive(dynamic.spawner_id) &&
            uint(dynamic.expand_id ?? 0),
        'Saved dynamic world-object identity is malformed',
    )
    ensure(
        tables.find('world_spawner', dynamic.spawner_id),
        'Saved dynamic world-object spawner is missing',
        ErrorCode.SpawnerConfIsNull,
    )
    if (record.pos !== undefined)
        valid(
            object(record.pos) && ['x', 'y', 'z'].every((axis) => Number.isFinite(record.pos[axis])),
            'Saved dynamic world-object position is malformed',
        )
    for (const field of ['active', 'complete', 'across_day'])
        if (record[field] !== undefined)
            valid(typeof record[field] === 'boolean', 'Saved dynamic world-object flag is malformed')
}

export function dynamicWorldObjectSnapshot(tables, state, mapId) {
    ensure(positive(mapId) && tables.find('world_city', mapId), 'Unknown dynamic-object map', ErrorCode.InvalidTarget)
    const records = worldView(state)
    valid(records === undefined || object(records), 'Dynamic world-object storage is malformed')
    const objs = [],
        prefix = mapId + ':'
    for (const key of Object.keys(records ?? {})) {
        if (!key.startsWith(prefix)) continue
        const record = records[key]
        if (!record?.expand_data?.dynamic_obj) continue
        validateDynamicWorldObject(tables, Number(key.slice(prefix.length)), record)
        // Typed current WorldObj fields only; private claims remain untouched.
        objs.push(
            structuredClone(
                Object.fromEntries(
                    worldFields.filter((field) => record[field] !== undefined).map((field) => [field, record[field]]),
                ),
            ),
        )
    }
    return { map_id: mapId, objs }
}

// Validate static position data once per unchanged row. 9170 does not need
// actor creation, a combat lookup, or another position for every poll.
const checkedPositions = new WeakMap()
function queryStaticSpawner(world, map, id, row) {
    ensure(row.cityId === map, 'Object is not in current map')
    if (!checkedPositions.has(row) || checkedPositions.get(row) !== row.position) {
        const source = world.object(map, id)
        checkedPositions.set(row, row.position)
        return source.spawner
    }
    return world.find('world_spawner', row.spawnerId)
}
// Current ServerMap.ShouldQueryObjectInfo only queues basicType2.
// These are completion facts, not AOI presence or appearance permissions:
// QueryObjState_Invalid0,UnComplete1,Complete2. An unsolved/solved local
// CommonState is separate from the server WorldObj.complete collection fact.
export function queryWorldObjectStates(tables, state, requested = []) {
    ensure(
        Array.isArray(requested) && requested.length <= 100 && requested.every(positive),
        'Invalid world-object query batch',
        ErrorCode.InvalidArgument,
    )
    ensure(!state.sharedTeamRun, 'Shared world-object queries are deferred', ErrorCode.FunctionClosed)
    valid(positive(state.world.map_id), 'World-object query map is malformed')
    const records = worldView(state)
    valid(records === undefined || object(records), 'World-object query storage is malformed')
    const sources = scopedTables(tables, state),
        world = catalog(sources),
        map = state.world.map_id,
        name = world.staticMapName(map)
    return {
        data_list: [...new Set(requested)].map((id) => {
            const record = records?.[map + ':' + id]
            valid(record === undefined || object(record), 'Queried world-object record is malformed')
            if (record) {
                valid(record.obj_id === undefined || record.obj_id === id, 'Queried world-object identity is malformed')
                for (const key of ['active', 'complete'])
                    valid(
                        record[key] === undefined || typeof record[key] === 'boolean',
                        'Queried world-object flag is malformed',
                    )
                valid(
                    record.expand_data === undefined || object(record.expand_data),
                    'Queried world-object expansion is malformed',
                )
            }
            const dynamic = record?.expand_data?.dynamic_obj
            valid(dynamic === undefined || object(dynamic), 'Queried dynamic world-object definition is malformed')
            const row = dynamic || !name ? undefined : world.find(name, id)
            // An orphan/retired saved record does not revive an absent definition.
            // Include a typed0 entry so the client can release this batch waiter.
            if (!row && dynamic === undefined) return { obj_id: id, state: 0 }
            const spawner = dynamic
                ? worldSource(sources, state, id, true).spawner
                : queryStaticSpawner(world, map, id, row)
            ensure(spawner, 'Queried world-object spawner is unavailable', ErrorCode.SpawnerConfIsNull)
            valid(uint(spawner.basicType), 'Queried world-object spawner class is malformed')
            if (spawner.basicType !== 2) return { obj_id: id, state: 0 }
            valid(
                dynamic !== undefined || [0, 1].includes(row.initialCompleteState),
                'Queried world-object initial completion is malformed',
            )
            return { obj_id: id, state: (record?.complete ?? row?.initialCompleteState === 1) ? 2 : 1 }
        }),
    }
}
