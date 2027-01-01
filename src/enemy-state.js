import { massKiboRow } from './mass-kibo-source.js'
import { managedRandomHabitat } from './world-random-habitats.js'
import { worldView } from './world-object-draft.js'
import { readDraftField } from './query-draft.js'
import { WorldObjectCatalog } from './world-objects.js'
import { selectedWorldDifficulty } from './world-difficulty-catalogue.js'
import { TaskGraphs, asList, nodeConditions } from './tasks.js'
import { pairValue } from './battle.js'
import { taskEnemyGroups } from './task-enemy-groups.js'
import { arenaProperty } from './npc-kibo-properties.js'
import { taskEnemyPacks } from './task-enemy-slots.js'
import { abyssTables } from './abyss-catalog.js'
import { abyssEnemyHpScale } from './abyss-battle-config.js'
import { worldCondition } from './handlers/world-objects.js'
import { trackingConditionResult } from './pet-tracking-conditions.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import {
    dungeonBaseEnemyScales,
    dungeonEnemyScales,
    taskEnemyScales,
    scaledEnemyHpValue,
} from './dungeon-enemy-scale.js'
import { enemyHpPhases } from './enemy-hp-phases.js'
import { rebornDoorEnemySource } from './reborn-door-source.js'
import { enemyDifficultyLevel, defaultMonsterLevel } from './enemy-level-lookups.js'
const catalogs = new WeakMap()
// EnemyUnit.GetMonsterCreateData uses the group's camp. Keep exceptions
// on the resolved definition only, outside persisted entity snapshots.
const groupCamps = new WeakMap()
export function enemyCamp(definition, pack) {
    return groupCamps.get(definition) ?? pack?.ECampType ?? 1
}
// GetMonsterCreateData takes the group camp, while GetKiboBossCreateData
// uses the pack. Never turn an allied pack into a kill via a neutral group.
export function alliedCombatUnit(definition, pack) {
    return pack?.ECampType === 2 || enemyCamp(definition, pack) === 2
}
export function enemyBaseHpValue(tables, definition) {
    const pack = tables.find('enemy_pack', definition.pack_id),
        enemy =
            pack?.specialCreateType === 1
                ? tables.find('hero', definition.config_id)
                : tables.find('enemy', definition.config_id)
    if (!enemy) return null
    const property = tables.find('unit_property', pack?.propertyId || enemy.propertyId),
        template = (3000 + (pack?.templateID || enemy.enemyType)) * 1000 + definition.level,
        base = tables.find('template_value', property?.baseAttributeId),
        growth = tables.find('template_value', template)
    if (!base || !growth) return null
    return Math.fround(Math.fround(pairValue(base.baseAttribute, 5) * pairValue(growth.baseAttribute, 5)) / 10000)
}
// One synchronous publication can revisit hundreds of old scene actors.
// Index only the active task bindings. HP, epoch and actor state stay live.
function taskBindings(tables, state, graphs) {
    const direct = new Map()
    for (const task of state.tasks ?? []) {
        for (const node of task.nodes) {
            const graph = graphs.get(task.task_id)
            for (const q of nodeConditions(graph.nodes.get(node.node_id))) {
                const base = q.__type_TaskConditionBaseData ?? {}
                for (const data of asList(
                    base.__type_TaskCondEnemiesGroupData?.enemiesDatas ??
                        base.__type_TaskCondFractalPetCatchData?.enemyData,
                )) {
                    if (data?.sceneId !== state.world.map_id) continue
                    // Preserve the last matching node and first controller precedence.
                    direct.set(data.createNpcId, {
                        data,
                        taskConfig: graph.config,
                        taskId: task.task_id,
                        node: node.node_id,
                        groupId: data.__type_TaskEnemiesOverrideData?.enemiesGroupId,
                    })
                }
            }
        }
    }
    return { direct, controllers: taskEnemyGroups(tables, state) }
}
export function enemyDefinition(tables, state, uuid, report = null, publication) {
    if (state.abyssRun?.map_id === state.world.map_id) tables = abyssTables(tables)
    const arena = state.combat?.npcDuel
    const actor = arena?.map_id === state.world.map_id ? arena.actors[String(uuid)] : null
    if (actor)
        return {
            config_id: actor.config_id,
            level: actor.level,
            max_hp: actor.base_properties
                ? Math.max(0, arenaProperty({ tables, state }, String(uuid), 5))
                : actor.max_hp,
            npc_duel: true,
        }
    // A single report can revisit the same fixed spawn for every Add, Free and Hurt.
    // Dynamic rosters and dungeon/task overrides must be resolved at the point of use.
    const map = state.world.map_id
    const eligible =
        report &&
        !arena &&
        !state.rebornDoors?.active &&
        !state.entrust?.run &&
        !state.storyCampaign &&
        !state.cultTrial &&
        !state.abyssRun
    const previous = eligible && report.get(uuid)
    if (
        previous &&
        previous.tables === tables &&
        // A resident cache spans report drafts; everything a fixed spawn is
        // derived from is still compared below.
        (report.resident || previous.battle === state.combat) &&
        previous.epoch === state.combat?.runtimeEpoch &&
        previous.map === map &&
        !worldView(state)?.[previous.objectKey]?.expand_data &&
        previous.activations === state.combat?.enemyActivations &&
        previous.level === state.combat?.entities?.[uuid]?.level &&
        (previous.difficulty === undefined || previous.difficulty === selectedWorldDifficulty(tables, state))
    )
        return previous.definition
    const id = BigInt(uuid),
        kind = Number(id >> 56n)
    if (kind !== 3 && kind !== 4 && kind !== 7) return null
    const slot = Number((id >> 32n) & 0xffffffn),
        object = Number(id & 0xffffffffn)
    const objectKey = eligible && kind === 3 ? map + ':' + object : null
    const reusable = objectKey !== null && !worldView(state)?.[objectKey]?.expand_data
    let cached = catalogs.get(tables)
    if (!cached) {
        cached = { world: new WorldObjectCatalog(tables, tables.abyss_directory), graphs: new TaskGraphs(tables) }
        catalogs.set(tables, cached)
    }
    let packId,
        camp,
        worldRow,
        taskConfig,
        groupSize,
        taskGroup,
        livePack,
        taskSourceId,
        taskSourceNode,
        activationSource,
        scaleGroupId,
        rebornSource,
        fixedSpawn
    if (kind === 7) {
        for (const [key, entry] of Object.entries(readDraftField(state, 'playableEnemies') ?? {})) {
            if (!key.startsWith(state.world.map_id + ':')) continue
            packId = entry.entities.find((e) => e.uuid === uuid)?.config_id
            if (packId) {
                groupSize = entry.entities.filter((e) => e.container === object).length
                break
            }
        }
    } else {
        let groupId, bindings
        // Task-spawned enemy containers use the configured createNpcId.
        if (kind === 4) {
            bindings = publication?.bindings ?? taskBindings(tables, state, cached.graphs)
            if (publication) publication.bindings = bindings
            const node = bindings.direct.get(object)
            const configured = node?.groupId ? node : bindings.controllers.find((group) => group.objectId === object)
            if (configured) {
                groupId = configured.groupId
                taskGroup = configured.data
                taskConfig = configured.taskConfig
                taskSourceId = configured.taskId
                taskSourceNode = configured.node
            }
        }
        if (!groupId && kind === 3) {
            let row
            rebornSource = rebornDoorEnemySource(tables, state, object)
            if (rebornSource) {
                row = rebornSource.row
                groupId = rebornSource.door.groupId
            } else
                try {
                    row = cached.world.find('worldmap_' + state.world.map_id, object)
                } catch (error) {
                    if (error.code !== 'ENOENT') throw error
                }
            row ??= massKiboRow(worldView(state)?.[state.world.map_id + ':' + object], state.world.map_id)
            if (row) {
                worldRow = row
                const record = worldView(state)?.[state.world.map_id + ':' + object]
                const dynamic = record?.expand_data?.dynamic_obj
                const spawner = cached.world.find('world_spawner', dynamic?.spawner_id || row.spawnerId)
                if (spawner?.objectType === 50) {
                    fixedSpawn = true
                    groupId = dynamic?.expand_id || row.expandId
                    scaleGroupId = groupId
                }
                // Random habitats are potential pools. Only a selected current
                // server snapshot defines which group and pack can be fought/caught.
                if (spawner?.objectType === 51) {
                    const selected = record?.expand_data?.random_battle_group
                    const managed = managedRandomHabitat(tables, dynamic?.expand_id || row.expandId, record)
                    if (managed) {
                        // Current EnterBattleCreateEnemyProcess creates the
                        // full selected roster, not just VisibleEnemies.
                        if (slot < managed.roster.length) groupId = managed.groupId
                    } else {
                        const random = tables.find('world_enemy_group_random', dynamic?.expand_id || row.expandId)
                        const completed = random?.commonCondition
                            ? trackingConditionResult(
                                  () => worldCondition(random.commonCondition, state, tables),
                                  random.commonCondition,
                                  {
                                      map_id: state.world.map_id,
                                      obj_id: object,
                                      field: 'commonCondition',
                                      random_id: random.id,
                                  },
                              )
                            : false
                        if (completed === undefined) return null
                        const pool =
                            completed && random.conditionCompleteEnemyGroup
                                ? random.conditionCompleteEnemyGroup
                                : random?.enemyGroupRandom
                        const allowed = new Set(
                            String(pool ?? '')
                                .split('|')
                                .flatMap((part) => {
                                    const entries = (part.split('#')[1] ?? '').split(',').map(Number)
                                    return entries.filter((id, index) => index % 2 === 0 && entries[index + 1] > 0)
                                }),
                        )
                        const monster = selected?.monsters?.find((m, index) => (m.obj_key?.obj_index ?? index) === slot)
                        if (
                            allowed.has(selected?.record_group_id) &&
                            monster &&
                            (!selected.world_indexes || selected.world_indexes.includes(slot))
                        )
                            groupId = selected.record_group_id
                    }
                }
                const live =
                    rebornSource || spawner?.objectType === 50
                        ? record?.expand_data?.battle_group
                        : spawner?.objectType === 51
                          ? record?.expand_data?.random_battle_group
                          : null
                const monster = live?.monsters?.find((m, index) => (m.obj_key?.obj_index ?? index) === slot)
                if (
                    groupId &&
                    monster?.enemy_pack &&
                    (!live.world_indexes || live.world_indexes.includes(slot)) &&
                    (!monster.uid || String(monster.uid) === String(uuid))
                )
                    livePack = monster.enemy_pack
            }
        }
        if (groupId) {
            if (kind === 4) {
                const controller = bindings.controllers.find(
                    (entry) =>
                        entry.objectId === object &&
                        entry.groupId === groupId &&
                        (taskSourceId === undefined || entry.taskId === taskSourceId),
                )
                if (controller) taskSourceId = controller.taskId
                if (taskSourceId !== undefined && (controller || taskSourceNode !== undefined)) {
                    ensure(
                        state.taskEpochs === undefined ||
                            (state.taskEpochs &&
                                typeof state.taskEpochs === 'object' &&
                                !Array.isArray(state.taskEpochs)),
                        'Invalid task epoch map for combat source',
                        ErrorCode.GameConfig,
                    )
                    const epoch = state.taskEpochs?.[taskSourceId]
                    ensure(
                        epoch === undefined || (Number.isSafeInteger(epoch) && epoch >= 0),
                        'Invalid task epoch for combat source',
                        ErrorCode.GameConfig,
                    )
                    // Local deliveryKey already uses baseline epoch0 for old
                    // task records. A controller ordinal is stable while its
                    // override-node activation filter changes across nodes.
                    activationSource = {
                        task_id: taskSourceId,
                        task_epoch: epoch ?? 0,
                        owner_kind: controller ? 'controller' : 'node',
                        owner_id: controller ? controller.controllerIndex : taskSourceNode,
                    }
                }
            }
            // Report the resolved group (including habitat and door overrides)
            // to the outgoing snapshot without persisting it on combat actors.
            if (publication) publication.groupId = groupId
            const group = tables.find('world_enemy_group', groupId)
            camp = group?.campType
            const packs = taskGroup
                ? taskEnemyPacks(tables, taskGroup)
                : String(group?.enemyList ?? '')
                      .split('|')
                      .filter(Boolean)
                      .map(Number)
            groupSize = packs.length
            packId = livePack || packs[slot]
        }
    }
    if (!packId) return null
    const pack = tables.find('enemy_pack', packId),
        enemy =
            pack?.specialCreateType === 1
                ? tables.find('hero', pack.enemyId)
                : tables.find('enemy', pack?.enemyId || packId)
    if (!enemy) return null
    // EntityLevelUtility0600e009 uses the first worldAreaId override.
    let parameter = pack?.levelParameter ?? 0
    if (pack?.levelPolicy === 1 && worldRow) {
        const area = Number(String(worldRow.worldAreaIds).split('|')[0])
        parameter = pairValue(pack.levelAreaParameter, area) ?? parameter
    }
    if (pack?.levelPolicy === 4) parameter = taskConfig?.levelParameter || parameter
    const dungeonId =
        state.entrust?.run?.map_id === state.world.map_id
            ? state.entrust.run.dungeon_id
            : state.storyCampaign?.map_id === state.world.map_id
              ? state.storyCampaign.dungeon_id
              : state.cultTrial?.map_id === state.world.map_id
                ? state.cultTrial.dungeon_id
                : state.abyssRun?.map_id === state.world.map_id
                  ? state.abyssRun.dungeon_id
                  : null
    const dungeon = dungeonId ? tables.find('dungeon', dungeonId) : null
    const difficulty =
        rebornSource?.worldLevel ??
        ([1, 4].includes(pack?.levelPolicy) ? selectedWorldDifficulty(tables, state) : undefined)
    const configured =
        pack?.levelPolicy === 3 && dungeon
            ? enemyDifficultyLevel(tables, parameter, dungeon.diffType, 0)
            : [1, 4].includes(pack?.levelPolicy)
              ? enemyDifficultyLevel(tables, parameter, difficulty, state.world.map_id)
              : pack?.levelPolicy === 2
                ? parameter
                : undefined
    const defaultLevel = defaultMonsterLevel(tables)
    const level = Math.max(
        1,
        pack?.levelPolicy === 3 && dungeon
            ? (configured ?? state.combat?.entities?.[uuid]?.level ?? defaultLevel)
            : (state.combat?.entities?.[uuid]?.level ?? configured ?? defaultLevel),
    )
    const rawHp = enemyBaseHpValue(tables, { pack_id: packId, config_id: enemy.id, level })
    if (rawHp === null) return null
    let phaseBase = rawHp,
        maxHp = Math.floor(rawHp)
    // Current commissions, story dungeons and cultivation apply the
    // base group scale before truncating HP. Story/CultTrial branches do not
    // merge participant coefficients. Archive spawning and later combat must
    // share this definition rather than applying a second snapshot-only scale.
    const cultivation = state.cultTrial?.map_id === state.world.map_id
    const baseDungeon = cultivation || state.storyCampaign?.map_id === state.world.map_id
    if (taskConfig) {
        phaseBase = scaledEnemyHpValue(
            rawHp,
            taskEnemyScales(tables, taskConfig.id, taskGroup.__type_TaskEnemiesOverrideData.enemiesGroupId),
        )
        maxHp = Math.floor(phaseBase)
    } else if (
        kind === 3 &&
        worldRow &&
        !taskConfig &&
        dungeon &&
        (state.entrust?.run?.map_id === state.world.map_id || baseDungeon) &&
        scaleGroupId > 0
    ) {
        phaseBase = scaledEnemyHpValue(
            rawHp,
            baseDungeon
                ? dungeonBaseEnemyScales(tables, dungeon.id, state.world.map_id, scaleGroupId)
                : dungeonEnemyScales(tables, dungeon.id, state.world.map_id, scaleGroupId, 1),
        )
        maxHp = Math.floor(phaseBase)
    }
    if (!taskConfig && state.abyssRun?.map_id === state.world.map_id) {
        phaseBase = scaledEnemyHpValue(
            rawHp,
            new Map([[5, abyssEnemyHpScale(tables, state.abyssRun.dungeon_id, object)]]),
        )
        maxHp = Math.floor(phaseBase)
    }
    if (!Number.isSafeInteger(maxHp) || maxHp <= 0 || maxHp > 0xffffffff) return null
    const definition = {
        config_id: enemy.id,
        pack_id: packId,
        level,
        max_hp: maxHp,
        ...(String(enemy.hpIndex ?? '').includes('|')
            ? { hp_phases: enemyHpPhases(phaseBase, enemy.hpIndex, maxHp) }
            : {}),
        object_id: object,
        slot,
        group_size: groupSize,
        ...(activationSource ? { activation_source: activationSource } : {}),
    }
    if (camp !== undefined && camp !== pack?.ECampType) groupCamps.set(definition, camp)
    if (reusable && fixedSpawn)
        report.set(uuid, {
            tables,
            battle: report.resident ? undefined : state.combat,
            epoch: state.combat?.runtimeEpoch,
            objectKey,
            map,
            activations: state.combat?.enemyActivations,
            level: state.combat?.entities?.[uuid]?.level,
            difficulty,
            definition,
        })
    return definition
}
