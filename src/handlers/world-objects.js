import { recordPetPuzzleWorldCompletion } from '../pet-puzzle-progress.js'
import { worldMapUnlocked } from '../world-map-unlocks.js'
import { recordCrisisTrigger } from '../crisis-surprise.js'
import { worldView, editWorld, putWorld } from '../world-object-draft.js'
import { ErrorCode } from '../error-codes.js'
import { activateWorldPoint, isWorldPointObject } from '../world-point-activation.js'
import { observeWorldPointExploration } from '../world-point-exploration.js'
import { recordRegionalPuzzleCompletion, observeRegionalPuzzleExploration } from '../regional-puzzle-exploration.js'
import { astraxiomPickupReward } from '../astraxiom.js'
import { wildEggReward, recordWildEggAward } from '../wild-eggs.js'
import { petPuzzleRule } from '../pet-puzzles.js'
import { registerWorldElevator } from './world-elevator.js'
import { rewardSource } from '../reward-source.js'
import { displayRewards } from '../reward-display.js'
import { readDraftField } from '../dirty-rows.js'
import { ensure, syncPlayer } from './common.js'
import { settleStoryCampaignScene } from './story-campaign.js'
import { WorldObjectCatalog, dropRowsFor } from '../world-objects.js'
import { isCurrentDynamicWorldObjectId, worldItemInteractionSource } from '../world-object-aoi.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { spend, spendCurrency } from '../inventory.js'
import { applyRepairVisuals } from '../world-repairs.js'
import { completeEntrustObject, validateEntrustObjectInteraction, beginMaterialStoryInteraction } from './entrust.js'
import { taskNodeCompleted } from '../tasks.js'
import { isFieldChest, recordWorldChestOpen } from '../world-chest-progress.js'
import { requireWorldInteractionRange } from '../world-interaction-range.js'
import { abyssStartMarkerInteraction } from '../abyss-start-marker.js'
import { startAbyssBattle } from '../abyss-battle.js'
import { currentWorldHour } from '../world-time.js'
import { scheduleWorldDailyCollection, sendDynamicMapSnapshot } from '../world-daily-collections.js'
import { elementalWorldDropSource, elementalWorldDrop } from '../world-elemental-drops.js'
import { toolCollectionSource, toolCollectionYield, recordToolCollection } from '../tool-collection-progress.js'
import { recordWorldMaterialCollection } from '../world-material-count.js'
import { collectingSpawners } from '../world-collecting-catalogue.js'
import harvest from '../../configs/world-collection-harvest.json' with { type: 'json' }
const finalHarvest = new Map(harvest.finalOnly.map((rule) => [rule.collectionId, rule]))
// Retained LOCAL resource-to-drop bindings, not recovered official foreign keys.
// Current107 resource bindings/103 prefab containers did not yield the final
// drop selector. Do not infer new bindings from similar IDs or item names;
// see WORLD-RESOURCE-DROP-SOURCES-1.0.0.md for evidence and the remaining gap.
const collectionFinalDrops = new Map([
    [650010, 44001],
    [650020, 44003],
    [650030, 44004],
    [650170, 41091],
    [650180, 41092],
    [650190, 41001],
    [650270, 43012],
    [650290, 43001],
    [650291, 43001],
    [650310, 43004],
    [650320, 43005],
    [650340, 43002],
    [650560, 42091],
    [650890, 41093],
    [650910, 44002],
    [651004, 41095],
    [651006, 41094],
    [651013, 43011],
    [651014, 43011],
])
export function worldCondition(value, state, tables, sceneId) {
    if (!value) return true
    return String(value)
        .split('|')
        .every((part) => {
            const [kind, a, b, ...extra] = part.split('#').map(Number)
            if (kind === 2012) {
                ensure(
                    extra.length === 1 && [a, b, extra[0]].every((id) => Number.isSafeInteger(id) && id > 0),
                    'Invalid task-node range appearance condition',
                    ErrorCode.GameConfig,
                )
                const task = readDraftField(state, 'tasks')?.find((entry) => entry.task_id === a)
                if (!task) return false
                const executing = (id) => task.nodes.some((node) => node.node_id === id),
                    finished = (id) => task.finish_nodes.includes(id)
                // Current TaskStepInRangeCond uses task execution membership,
                // not numeric node ordering or a remembered branch choice.
                return (finished(b) || executing(b)) && (!finished(extra[0]) || executing(extra[0]))
            }
            ensure(
                !extra.length && [kind, a].every(Number.isInteger),
                'Invalid world object condition',
                ErrorCode.GameConfig,
            )
            if (kind === 2525) {
                // TaskCheckGameStatusCond reads the playable ID. PlayableStore
                // also treats the completed-step window before 9404 as done.
                ensure(
                    a > 0 && (b === undefined || (Number.isSafeInteger(b) && !part.endsWith('#'))),
                    'Invalid playable appearance condition',
                    ErrorCode.GameConfig,
                )
                const map = sceneId ?? state.world?.map_id
                if (!map || !tables?.find('playable', a)) return false
                const finish = readDraftField(state, 'playableFinishes')?.[a]
                if (finish?.map_id === map) return true
                const run = readDraftField(state, 'playableRuns')?.[a]
                return run?.map_id === map && (run.status === 2 || run.status === 3)
            }
            if (kind === 2554) {
                ensure(
                    a > 0 && (b === 0 || b === 1) && !part.endsWith('#'),
                    'Invalid map unlock condition',
                    ErrorCode.GameConfig,
                )
                return worldMapUnlocked(tables, state, a, b)
            }
            if (kind === 2010) {
                ensure(
                    [a, b].every((hour) => Number.isInteger(hour) && hour >= 0 && hour <= 24),
                    'Invalid world time range condition',
                    ErrorCode.GameConfig,
                )
                const hour = currentWorldHour(tables, state)
                return a === b || (a < b ? hour >= a && hour < b : hour >= a || hour < b)
            }
            if (kind === 2004) return state.player.basic_info.lv >= a
            if (kind === 2007)
                return (readDraftField(state, 'taskRecords') ?? []).some(
                    (record) => record.task_id === a && record.count > 0,
                )
            if (kind === 12045) {
                ensure(Number.isInteger(b) && b > 0, 'Invalid task-step appearance condition', ErrorCode.GameConfig)
                return taskNodeCompleted(state, a, b)
            }
            ensure(false, `Unsupported world object condition ${kind}`, ErrorCode.FunctionClosed)
        })
}
function stateData(input, depth = 0) {
    ensure(depth < 8 && (input.children ?? []).length <= 64, 'World state nesting limit')
    const result = {}
    for (const key of ['step', 'cur_hp'])
        if (input[key] !== undefined) {
            ensure(Number.isInteger(input[key]) && input[key] >= 0, 'Invalid world state')
            result[key] = input[key]
        }
    if (input.complete !== undefined) result.complete = !!input.complete
    if (input.children?.length) result.children = input.children.map((x) => stateData(x, depth + 1))
    return result
}
function collectionReward(catalog, spawner, collecting) {
    const entry = collecting.length === 1 && spawner.objectType === 12 ? collecting[0] : null
    const rule = entry && finalHarvest.get(entry.id)
    if (rule) {
        const rows = dropRowsFor(catalog.get('drop'), rule.dropId)
        ensure(
            entry.itemId === rule.itemId &&
                rows.some((row) => row.type === entry.itemType && row.itemId === rule.itemId && row.weight > 0),
            'Invalid final collection drop mapping',
            ErrorCode.GameConfig,
        )
        return { dropId: rule.dropId, finalOnly: true }
    }
    const dropId = collectionFinalDrops.get(spawner.resourceId)
    const ordinary =
        !dropId && collecting.length
            ? { itemtype: collecting[0].itemType, itemid: collecting[0].itemId, itemnum: 1 }
            : null
    return { dropId, ordinary }
}
export function registerWorldObjects(on, tables) {
    registerWorldElevator(on, tables)
    const catalog = new WorldObjectCatalog(tables)
    on('WorldCommonRepair', (c, r) => {
        const config = tables.find('common_world_repair', r.repair_id)
        ensure(config, 'Unknown world repair', ErrorCode.CommonRepairConfNot)
        ensure(
            config.cityId === c.state.world.map_id && config.worldmapId === r.obj_id,
            'Repair does not belong to this object/map',
            ErrorCode.CommonRepairNotEqual,
        )
        const { row } = catalog.object(c.state.world.map_id, r.obj_id)
        ensure(worldCondition(row.appearCond, c.state, c.tables), 'Repair object is not available')
        const key = `${c.state.world.map_id}:${r.obj_id}`,
            old = worldView(c.state)?.[key]
        if (old?.complete || old?.claims?.repair) {
            const objects = applyRepairVisuals(tables, c.state, c.state.world.map_id, r.obj_id, catalog)
            if (objects.length)
                c.pushBefore('CSProtoWorldMapSync', {
                    cmd: 2,
                    map_id: c.state.world.map_id,
                    map_info: {
                        creator_id: c.id,
                        map_id: c.state.world.map_id,
                        exist: true,
                        area_id: c.state.world.area_id,
                        objs: objects,
                    },
                })
            const { claims, ...obj } = worldView(c.state)[key]
            return { obj, rewards: { rewards: [] } }
        }
        const costs = parseRewards(config.cost),
            bag = new Map()
        ensure(
            costs.every((item) => [3, 10].includes(item.itemtype)),
            'Unsupported repair material',
            ErrorCode.GameConfig,
        )
        for (const cost of costs) {
            if (cost.itemtype === 3) bag.set(cost.itemid, (bag.get(cost.itemid) ?? 0) + cost.itemnum)
            else spendCurrency(c.state, cost.itemid, cost.itemnum)
        }
        if (bag.size) spend(c.state, bag, 0, c.now)
        const budget = { count: 0 }
        const rewardRows = parseRewards(config.reward).flatMap((reward) => {
            if (reward.itemtype !== 27) return [reward]
            ensure(reward.itemnum <= 512, 'Repair drop roll limit', ErrorCode.GameConfig)
            return Array.from({ length: reward.itemnum }, () =>
                catalog.drops(reward.itemid, c.randomInt, budget),
            ).flat()
        })
        const rewards = grantRewards(tables, c.state, rewardRows)
        const record = putWorld(c.state, key, {
            ...old,
            obj_id: r.obj_id,
            complete: true,
            state_data: { ...old?.state_data, step: 1, complete: true },
            claims: { ...old?.claims, repair: { id: r.repair_id, time: c.now } },
        })
        const objects = applyRepairVisuals(tables, c.state, c.state.world.map_id, r.obj_id, catalog)
        c.pushBefore('CSProtoWorldMapSync', {
            cmd: 2,
            map_id: c.state.world.map_id,
            map_info: {
                creator_id: c.id,
                map_id: c.state.world.map_id,
                exist: true,
                area_id: c.state.world.area_id,
                objs: objects,
            },
        })
        syncPlayer({ ...c, push: c.pushBefore })
        const { claims, ...obj } = record
        return { obj, rewards: { rewards } }
    })
    on('WorldObjInteract', (c, r) => {
        const requested = r.objs ?? []
        ensure(requested.length <= 64, 'Too many object interactions')
        if (worldView(c.state) == null) c.state.worldObjects = {}
        const output = [],
            points = [],
            completedBreakables = new Map()
        const unlocked = new Set()
        let needsPlayerSnapshot = false,
            pickedRefreshEgg = false,
            pendingPuzzles
        for (const input of requested) {
            const id = input.obj?.obj_id,
                key = `${c.state.world.map_id}:${id}`,
                dynamic = worldView(c.state)[key]?.expand_data?.dynamic_obj,
                sourceRegistered = !isCurrentDynamicWorldObjectId(id) || !!dynamic
            ensure(sourceRegistered, 'Dynamic pickup source is not registered in current map', ErrorCode.WorldObjExist)
            const { row, spawner, pos } = dynamic
                    ? worldItemInteractionSource(tables, c.state, id)
                    : catalog.object(c.state.world.map_id, id),
                old = editWorld(c.state, key) ?? {
                    obj_id: id,
                    complete: !!row.initialCompleteState,
                    last_reward_step: 0,
                    state_data: { step: 0, complete: false },
                }
            ensure(
                !dynamic || spawner.objectType === 31,
                'Dynamic pickup class is not implemented',
                ErrorCode.FunctionClosed,
            )
            ensure([0, 1, 2].includes(input.interact_type ?? 0), 'Unknown world interaction mode')
            const incoming = stateData(input.obj.state_data ?? {})
            const directory = collectingSpawners(tables)
            const direct = directory.get(spawner.id)
            const alias =
                c.state.world.map_id === 101 && spawner.objectType === 12 && !direct
                    ? harvest.localRewardAliases[spawner.id]
                    : undefined
            const collecting = !row.statusReward ? (direct ?? (alias && directory.get(alias)) ?? []) : []
            const collection = !row.statusReward ? collectionReward(catalog, spawner, collecting) : {}
            // The closing hit can send the default zero step after the
            // preceding state update. Preserve the last reported step.
            if (collection.finalOnly && input.obj.complete && incoming.step === 0 && old.state_data?.step > 0)
                incoming.step = old.state_data.step
            const step = incoming.step ?? old.state_data?.step ?? 0
            const puzzle = petPuzzleRule(tables, row, spawner)
            ensure(puzzle || step >= (old.state_data?.step ?? 0), 'World state cannot move backwards')
            const full = !!input.obj.complete,
                chestClaimedBefore = !!old.claims?.complete,
                stage = !!incoming.complete,
                stageAdvanced = step > (old.state_data?.step ?? 0),
                // CommonState.complete means solved; TryInteractObject separately
                // sets WorldObj.complete when collecting the resulting chest.
                claim = full || (!puzzle && stage)
            validateEntrustObjectInteraction(c, id, claim)
            const abyssStart = abyssStartMarkerInteraction(c, row, spawner, input)
            if (abyssStart)
                ensure(
                    worldCondition(row.appearCond, c.state, c.tables) &&
                        (!row.disappearCond || !worldCondition(row.disappearCond, c.state, c.tables)) &&
                        worldCondition(abyssStart.action.interactCond, c.state, c.tables),
                    'Abyss start marker is not currently available',
                    ErrorCode.InvalidArgument,
                )
            const drops = String(row.statusReward || '')
                .split('|')
                .filter(Boolean)
                .map(Number)
            ensure(
                drops.every((x) => Number.isInteger(x) && x > 0),
                'Invalid world reward mapping',
                ErrorCode.GameConfig,
            )
            let record = {
                ...old,
                state_data: {
                    ...old.state_data,
                    ...incoming,
                    ...(puzzle ? { children: incoming.children ?? [] } : {}),
                },
                time: old.complete ? old.time : c.now,
                pos,
                complete: old.complete || full,
            }
            if (puzzle) record.active = record.complete ? !!row.keepOnComplete : (old.active ?? true)
            if (collection.finalOnly && !record.complete) record.active ??= true
            // Completion is authoritative for ordinary consumable objects.
            // Activated transfer points retain their separate persistent state.
            // Dynamic eggs have no static keepOnComplete column. The 9103
            // snapshot retains their completed inactive record until refresh.
            if (
                record.complete &&
                ((dynamic && spawner.objectType === 31) || (row.keepOnComplete === 0 && !isWorldPointObject(spawner)))
            )
                record.active = false
            const claims = old.claims ?? {}
            let rewards = [],
                dropIds = [],
                astraxiomPresentation = false,
                wildEggPlan
            // Tool collection bypasses CheckElementType and can report zero;
            // preserve its ordinary path. Nonzero outcomes use the explicit
            // current elemental mapping, not the generic collecting directory.
            const elemental = !drops.length && input.drop_type > 0 ? elementalWorldDropSource(catalog, spawner) : null,
                collectionMode = !elemental && (!!collection.dropId || collecting.length > 0),
                stageKey = `step:${step}`,
                pending = collectionMode
                    ? (!full && (stage || stageAdvanced) && !claims[stageKey]) || (full && !claims.complete)
                    : !claims[full ? 'complete' : stageKey]
            if ((claim || (collectionMode && stageAdvanced)) && !old.complete && pending) {
                const nearObject = (value) =>
                    value &&
                    ['x', 'y', 'z'].every(
                        (axis) => Number.isInteger(value[axis]) && Math.abs(value[axis] - pos[axis]) <= 200,
                    )
                const remoteStateOnly =
                    spawner.objectType === 12 &&
                    !drops.length &&
                    !collecting.length &&
                    input.interact_type === 2 &&
                    input.element_id > 0 &&
                    nearObject(input.pos) &&
                    nearObject(input.obj?.pos)
                requireWorldInteractionRange(c, {
                    position: pos,
                    baseCm: 5000,
                    allowRemote: remoteStateOnly,
                    scope: 'world-object',
                    targetId: row.id,
                    spawnerId: row.spawnerId,
                    objectType: spawner.objectType,
                    requestPosition: input.pos,
                    requestObjectPosition: input.obj?.pos,
                })
                ensure(
                    worldCondition(row.appearCond, c.state, c.tables) &&
                        (!row.disappearCond || !worldCondition(row.disappearCond, c.state, c.tables)),
                    'World object is not currently visible',
                )
                activateWorldPoint(c.tables, c.state, row, spawner, input)
                if (drops.length) {
                    const index = full ? drops.length - 1 : Math.max(0, step - 1)
                    ensure(index < drops.length, 'World reward step outside configuration')
                    if (!claims[`drop:${index}`]) {
                        dropIds = [drops[index]]
                        rewards = catalog.drops(drops[index], c.randomInt)
                        claims[`drop:${index}`] = true
                    }
                } else if (elemental && full) {
                    const selected = elementalWorldDrop(elemental, input)
                    dropIds = [selected.dropId]
                    rewards = catalog.drops(selected.dropId, c.randomInt)
                    claims.elemental_drop_v1 = selected.receipt
                } else if (collectionMode) {
                    const { dropId, ordinary } = collection
                    if (!full && !collection.finalOnly && (stage || stageAdvanced) && !claims[stageKey]) {
                        if (dropId) {
                            rewards.push(...catalog.drops(dropId, c.randomInt))
                            dropIds.push(dropId)
                        } else if (ordinary) rewards.push(ordinary)
                        claims[stageKey] = true
                    }
                    if (full && !claims.complete) {
                        if (dropId) {
                            rewards.push(...catalog.drops(dropId, c.randomInt))
                            dropIds.push(dropId)
                            claims.finalDrop_v2 = true
                        } else
                            rewards.push(
                                ...collecting.map((entry) => ({
                                    itemtype: entry.itemType,
                                    itemid: entry.itemId,
                                    itemnum: 1,
                                })),
                            )
                        claims.complete = true
                    }
                } else if (full && spawner.objectType === 31) {
                    // Current ordinary EggTakeup passes zero interact/tool IDs
                    // through TryInteractObject and marks WorldObj.complete.
                    ensure(
                        (input.interact_type ?? 0) === 0 &&
                            (input.interact_id ?? 0) === 0 &&
                            (input.tool_type ?? 0) === 0 &&
                            (input.tool_cfg_id ?? 0) === 0,
                        'Wild egg pickup arguments do not match the current sender',
                        ErrorCode.InvalidArgument,
                    )
                    ensure(
                        worldCondition(row.appearCond, c.state, c.tables) &&
                            (!row.disappearCond || !worldCondition(row.disappearCond, c.state, c.tables)),
                        'Wild egg source is not currently available',
                        ErrorCode.WorldObjExist,
                    )
                    wildEggPlan = wildEggReward(tables, spawner, c.randomInt)
                    rewards = [wildEggPlan.item]
                } else if (full && spawner.objectType === 37) {
                    ensure(
                        String(row.interactOptions || spawner.interactOps)
                            .split('|')
                            .map(Number)
                            .includes(input.interact_id),
                        'Astraxiom pickup action is outside its source',
                        ErrorCode.CannotInteract,
                    )
                    const action = tables.find('world_interact', input.interact_id)
                    ensure(action, 'Astraxiom pickup action configuration is missing', ErrorCode.GameConfig)
                    ensure(
                        action.interactAction === 10040 && (input.interact_type ?? 0) === 0,
                        'Astraxiom pickup interaction does not match its source',
                        ErrorCode.CannotInteract,
                    )
                    const item = astraxiomPickupReward(tables, c.state.world.map_id)
                    rewards = [item]
                    claims.astraxiom_pickup_v1 = { item_id: item.itemid, count: item.itemnum }
                    // Native callback owns the fly message. The authoritative
                    // bag delta precedes it;9133 must not create another drop.
                    astraxiomPresentation = true
                }
                if (rewards.length) {
                    const tool = collectionMode && toolCollectionSource(c.tables, c.state, row, spawner, input)
                    if (tool) rewards = toolCollectionYield(c.tables, input.tool_cfg_id, rewards, c.randomInt)
                    rewards = grantRewards(c.tables, c.state, rewards)
                    // MapStore keys its collection dictionary by world_collecting.id.
                    // A shared spawner can yield different materials; only mark
                    // entries actually obtained from this completed source.
                    if (full && spawner.objectType === 12 && direct?.length)
                        for (const entry of collecting)
                            if (
                                rewards.some(
                                    (r) =>
                                        r.itemtype === entry.itemType &&
                                        (r.itemid === entry.itemId || collection.finalOnly) &&
                                        r.itemnum > 0,
                                )
                            )
                                unlocked.add(entry.id)
                    if (collectionMode || elemental)
                        recordWorldMaterialCollection(
                            c.tables,
                            c.state,
                            row,
                            spawner,
                            full,
                            claims,
                            rewards,
                            dropIds.length > 0 || !!alias,
                        )
                    if (tool) recordToolCollection(c.state, tool, rewards)
                    if (wildEggPlan) {
                        ensure(
                            rewards.length === 1 &&
                                rewards[0].itemtype === 14 &&
                                rewards[0].itemid === wildEggPlan.item.itemid &&
                                rewards[0].itemnum === 1,
                            'Wild egg reward did not create the selected instance',
                            ErrorCode.GameConfig,
                        )
                        const receipt = {
                            map_id: c.state.world.map_id,
                            obj_id: id,
                            spawner_id: spawner.id,
                            egg_id: rewards[0].itemid,
                            egg_guid: Number(rewards[0].guid),
                            basis: wildEggPlan.basis,
                        }
                        recordWildEggAward(c.state, receipt)
                        claims.wild_egg_v1 = receipt
                        if (dynamic?.source_type === 3 && dynamic.refresh_pos_id && dynamic.refresh_id)
                            pickedRefreshEgg = true
                    }
                    // Plain material grants are covered by the dispatcher's
                    // pre-reply bag delta. Keep other grants in a mixed batch.
                    if (!collectionMode || !rewards.length || rewards.some((r) => r.itemtype !== 3))
                        needsPlayerSnapshot = true
                }
                if (!collectionMode) claims[full ? 'complete' : stageKey] = true
                if (!collection.finalOnly) record.last_reward_step = Math.max(old.last_reward_step ?? 0, step)
            }
            record.claims = claims
            record = putWorld(c.state, key, record)
            if (spawner.objectType === 163 && record.complete && !old.complete && !chestClaimedBefore)
                recordCrisisTrigger(c, 13041)
            const records = worldView(c.state)
            pendingPuzzles = recordRegionalPuzzleCompletion(
                c.tables,
                c.state,
                row,
                { complete: !!old.complete, claimed: chestClaimedBefore },
                record,
                pendingPuzzles,
            )
            recordPetPuzzleWorldCompletion(
                c,
                row,
                spawner,
                { complete: !!old.complete, claimed: chestClaimedBefore },
                record,
                input.ext_context,
            )
            recordWorldChestOpen(
                c,
                catalog,
                row,
                spawner,
                { complete: !!old.complete, claimed: chestClaimedBefore },
                record,
            )
            if (collectionFinalDrops.has(spawner.resourceId)) {
                const trace = (c.state.worldObjectRewardTrace ??= [])
                trace.push({
                    time: c.now,
                    obj_id: id,
                    old_step: old.state_data?.step ?? 0,
                    step,
                    stage_complete: stage,
                    obj_complete: full,
                    cur_hp: incoming.cur_hp,
                    drop_ids: dropIds,
                })
                if (trace.length > 64) trace.shift()
            }
            const { claims: ignored, ...wire } = record
            output.push({
                obj: wire,
                pos,
                rewards: {
                    // Current official book pickup publishes11025 ownership but
                    // leaves type28 out of9133's drop/reward presentation list.
                    rewards: astraxiomPresentation
                        ? []
                        : displayRewards(
                              tables,
                              rewards.filter((reward) => reward.itemtype !== 28),
                          ),
                    src: rewardSource(
                        c.tables,
                        isFieldChest(c.tables, c.state.world.map_id, spawner) ? 'worldChest' : 'worldObjectInteract',
                    ),
                },
                drop_ids: dropIds,
                interact_type: input.interact_type ?? 0,
                tool_type: input.tool_type ?? 0,
            })
            const entrustRewards = completeEntrustObject(c, id, claim)
            beginMaterialStoryInteraction(c, id)
            // Publish the existing abyss phase/first-wave producer only after
            // the validated marker completion has entered this transaction.
            if (abyssStart) startAbyssBattle(c)
            scheduleWorldDailyCollection(c.tables, c.state, row, spawner, records[key], c.now)
            const { claims: currentClaims, ...currentWire } = records[key]
            if (isWorldPointObject(spawner) && currentWire.complete && currentClaims?.complete) {
                records[key].active = true
                currentWire.active = true
                points.push(currentWire)
            }
            if (
                spawner.objectType === 12 &&
                !currentWire.across_day &&
                row.keepOnComplete === 0 &&
                currentWire.complete &&
                currentWire.active === false
            )
                completedBreakables.set(id, currentWire)
            output[output.length - 1].obj = currentWire
            if (entrustRewards.length) {
                output[output.length - 1].rewards.rewards.push(...displayRewards(tables, entrustRewards))
                needsPlayerSnapshot = true
            }
        }
        const worldStateObjects = [...points, ...completedBreakables.values()]
        if (worldStateObjects.length) {
            //9133 is consumed by DropItemManager for rewards only.9103 updates
            //ServerMap and MapObjSyncComponent.SetStateComplete in the scene.
            c.pushWorldObjects(
                {
                    cmd: 2,
                    map_id: c.state.world.map_id,
                    map_info: {
                        creator_id: c.id,
                        map_id: c.state.world.map_id,
                        exist: true,
                        area_id: c.state.world.area_id,
                        objs: worldStateObjects,
                    },
                },
                { before: true },
            )
        }
        // Daily resources, books and chests publish 9103 after 9133. The
        // inactive transition can immediately select the next tracked node.
        // Keep point and non-daily breakable notifications in their old order.
        const alreadySynced = new Set(worldStateObjects.map((obj) => obj.obj_id)),
            completedObjects = [
                ...new Map(
                    output
                        .filter(({ obj }) => obj.complete && !alreadySynced.has(obj.obj_id))
                        .map(({ obj }) => [obj.obj_id, obj]),
                ).values(),
            ]
        if (completedObjects.length)
            c.pushWorldObjects({
                cmd: 2,
                map_id: c.state.world.map_id,
                map_info: {
                    creator_id: c.id,
                    map_id: c.state.world.map_id,
                    objs: completedObjects,
                },
            })
        // 9103 updates the local ServerMap only. MapService retains a separate
        // remote cache across teleports; invalidate the collected slots there too.
        if (pickedRefreshEgg) sendDynamicMapSnapshot(c, c.state.world.map_id)
        if (unlocked.size) {
            const prior = readDraftField(c.state, 'worldCollectedIds') ?? []
            for (const id of prior) unlocked.delete(id)
            if (unlocked.size) {
                const collect_ids = [...unlocked]
                c.state.worldCollectedIds = [...prior, ...collect_ids]
                c.pushBefore('CSProtoWorldMapMarkListSync', { collect_ids })
            }
        }
        if (points.length) {
            const exploration = observeWorldPointExploration(c.tables, c.state, c.now)
            if (exploration) c.pushBefore('CSProtoWorldExplorationSync', exploration)
        }
        if (needsPlayerSnapshot) syncPlayer({ ...c, push: c.pushBefore })
        if (pendingPuzzles) {
            const exploration = observeRegionalPuzzleExploration(c.tables, c.state, c.now, pendingPuzzles)
            if (exploration) c.pushBefore('CSProtoWorldExplorationSync', exploration)
        }
        settleStoryCampaignScene(c, { interaction: true })
        return { objs: output }
    })
}
