import { ErrorCode } from '../error-codes.js'
import { taskEnemyGroups } from '../task-enemy-groups.js'
import { ensure } from './common.js'
import { enemyDefinition } from '../enemy-state.js'
import { combatState } from '../combat-state.js'
import { WorldObjectCatalog } from '../world-objects.js'
import playableSource from '../../configs/playable-enemies.json' with { type: 'json' }
import { observeArtifactSource } from '../source-diagnostics.js'
import { combatEntityStates } from '../combat-enemy-lifecycle.js'
import { hasPlayableHeroPreparation } from '../playable-hero-preparation.js'

const playableAssets = new Map(playableSource.playables.map((entry) => [entry.id, entry]))
const preparingPlacements = new WeakMap()

function preparationObjectId(tables, mapId, playId, objectId) {
    if (objectId) return objectId
    let cache = preparingPlacements.get(tables)
    if (!cache) preparingPlacements.set(tables, (cache = new Map()))
    const key = mapId + ':' + playId
    if (!cache.has(key)) {
        const placements = tables
            .get('worldmap_' + mapId)
            .filter((row) => row.expandId === playId && tables.find('world_spawner', row.spawnerId)?.objectType === 101)
        cache.set(key, placements.length === 1 ? placements[0].id : 0)
    }
    return cache.get(key)
}

function declaredPlayableHeroGroup(tables, mapId, objectId, playId, entry, entity) {
    observeArtifactSource('ai-heroes:playable-source', playableSource)
    const asset = playableAssets.get(playId)
    if (!asset || asset.fingerprint !== entry.config_fingerprint) return null
    const group = asset.groups.find(
        (group) => group.index === entity.index && group.enemies[entity.slot] === entity.config_id,
    )
    if (
        !group ||
        String(tables.find('world_enemy_group', group.enemy_group)?.enemyList ?? '')
            .split('|')
            .map(Number)[entity.slot] !== entity.config_id
    )
        return null
    if (objectId) {
        const object = tables.find('worldmap_' + mapId, objectId)
        if (object?.expandId !== playId || tables.find('world_spawner', object.spawnerId)?.objectType !== 101)
            return null
    }
    return group
}

// Current CheckReqMonsterUuids06008b7a releases actor UUIDs during AOI
// creation. AOIItemEnemy0600800c then needs9141 before gameplay can start.
// Resolve only a declared placed source and its already-issued identity;
// this lookup must not create a run, advance the task or mint another actor.
function preparingPlayableHero(c, mapId, objectId, playId, entry, entity) {
    const { tables, state } = c
    const row = tables.find('playable', playId),
        finish = state.playableFinishes?.[playId]
    if (
        !row ||
        !hasPlayableHeroPreparation(c, entry) ||
        (finish?.map_id === mapId && row.canRestart !== 1) ||
        !Number.isSafeInteger(entry.created_at) ||
        entry.created_at <= 0 ||
        !Number.isSafeInteger(entity.container) ||
        entity.container <= 0 ||
        entity.container > 0xffffffff ||
        !Number.isSafeInteger(entity.slot) ||
        entity.slot < 0 ||
        entity.slot > 0xffffff
    )
        return false
    // A scene-owned node can leave its optional obj_id zero. It still needs
    // a unique declared placement; a global pack or asset match is not enough.
    const bindingId = preparationObjectId(tables, mapId, playId, objectId)
    if (!bindingId) return false
    const group = declaredPlayableHeroGroup(tables, mapId, bindingId, playId, entry, entity)
    if (!group || entity.uuid !== ((7n << 56n) | (BigInt(entity.slot) << 32n) | BigInt(entity.container)).toString())
        return false
    return (
        Array.isArray(entry.monsters) &&
        entry.monsters.some(
            (monster) =>
                monster.uuid === entity.uuid &&
                monster.index === entity.index &&
                monster.enemy_group === group.enemy_group,
        )
    )
}

// Current SkipCreateAfterFinished06008abd does not skip restartable playables.
// Completion is not cancellation: their already-declared scene actors can be
// created again by native AOI. Reuse the issued UUID, never mint an owned hero.
function retainedCompletedHero(tables, state, mapId, objectId, playId, run, entry, entity) {
    const finish = state.playableFinishes?.[playId],
        row = tables.find('playable', playId)
    if (
        run.status !== 3 ||
        row?.canRestart !== 1 ||
        run.play_id !== playId ||
        finish?.play_id !== playId ||
        finish.map_id !== mapId ||
        !Number.isSafeInteger(run.time) ||
        !Number.isSafeInteger(finish.finished_at) ||
        finish.finished_at < run.time
    )
        return false
    return !!declaredPlayableHeroGroup(tables, mapId, objectId, playId, entry, entity)
}

export function syncAIHeroBeforeCreate(c, uuid) {
    const definition = enemyDefinition(c.tables, c.state, uuid)
    ensure(definition, 'AI hero attributes unavailable', ErrorCode.NoEnemyConf)
    ensure(
        c.tables.find('enemy_pack', definition.pack_id)?.specialCreateType === 1,
        'Combat actor is not an AI hero',
        ErrorCode.InvalidTarget,
    )
    const battle = combatState(c.state, c.now)
    const entity = (battle.entities[uuid] ??= combatEntityStates(battle)[uuid] ?? {
        uuid,
        ...definition,
        hp: definition.max_hp,
        sp: 0,
        alive_state: 0,
        updated_at: c.now,
    })
    // EnemyUnit reads EntityService's sync block during creation; the UUID
    // alone supplies no current HP. Send the block before releasing its waiter.
    c.pushBefore('CSProtoObjBattleInfoSync', {
        infos: [{ uuid, hp: entity.hp, sp: entity.sp ?? 0, alive_state: entity.alive_state ?? 0, reason: 1 }],
    })
}

export function registerAIHeroes(on, tables) {
    const world = new WorldObjectCatalog(tables)
    on('CSWorldObjAIHeroInfo', (c, r) => {
        const pack = tables.find('enemy_pack', r.enemy_pack_id)
        ensure(pack?.specialCreateType === 1 && tables.find('hero', pack.enemyId), 'Unknown AI hero pack')
        // Playable groups receive kind7 UUIDs in WorldObjEnemyInfo. Reuse that
        // exact actor identity, including for friendly heroes in those groups.
        for (const [key, entry] of Object.entries(c.state.playableEnemies ?? {})) {
            const [mapId, objectId, playId] = key.split(':').map(Number)
            const run = c.state.playableRuns?.[playId]
            if (mapId !== c.state.world.map_id) continue
            const currentRun = run?.map_id === mapId ? run : undefined
            const entity = entry.entities.find((entity) => entity.config_id === pack.id)
            if (
                !entity ||
                !(currentRun
                    ? [1, 2].includes(currentRun.status) ||
                      retainedCompletedHero(tables, c.state, mapId, objectId, playId, currentRun, entry, entity)
                    : preparingPlayableHero(c, mapId, objectId, playId, entry, entity))
            )
                continue
            if (entity && enemyDefinition(tables, c.state, entity.uuid)?.pack_id === pack.id) {
                syncAIHeroBeforeCreate(c, entity.uuid)
                return { enemy_pack_id: pack.id, uuid: entity.uuid }
            }
        }
        for (const entry of taskEnemyGroups(tables, c.state)) {
            const slots = String(tables.find('world_enemy_group', entry.groupId)?.enemyList ?? '')
                .split('|')
                .map(Number)
            const slot = slots.indexOf(pack.id)
            if (slot < 0) continue
            // Same task-container UUID layout as other units in this group.
            // The client builds the AI hero's skills/attributes from enemy_pack.
            // Keep it separate from the player's owned hero and formation.
            const uuid = ((4n << 56n) | (BigInt(slot) << 32n) | BigInt(entry.objectId)).toString()
            syncAIHeroBeforeCreate(c, uuid)
            return { enemy_pack_id: pack.id, uuid }
        }
        // Fixed scene groups (e.g. Miti in dungeon10071/map6207) already have
        // kind3 actors in WorldMapSync. Reuse their identity instead of minting
        // a second friendly hero or changing the player's trial formation.
        for (const [key, record] of Object.entries(c.state.worldObjects ?? {})) {
            if (!key.startsWith(c.state.world.map_id + ':') || record.active !== true || record.complete) continue
            const group = record.expand_data?.battle_group
            const entity = group?.monsters?.find((entry) => entry.enemy_pack === pack.id)
            if (!entity) continue
            const { row, spawner } = world.object(c.state.world.map_id, record.obj_id)
            if (spawner.objectType !== 50) continue
            const slot = entity.obj_key?.obj_index ?? 0
            if (group.world_indexes && !group.world_indexes.includes(slot)) continue
            const configured = String(tables.find('world_enemy_group', row.expandId)?.enemyList ?? '')
                .split('|')
                .map(Number)
            const uuid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString()
            if (
                configured[slot] !== pack.id ||
                entity.uid !== uuid ||
                enemyDefinition(tables, c.state, uuid)?.pack_id !== pack.id
            )
                continue
            syncAIHeroBeforeCreate(c, uuid)
            return { enemy_pack_id: pack.id, uuid }
        }
        ensure(false, 'AI hero is not configured in the active task scene or playable')
    })
}
