import contract from '../configs/current-crisis-execution.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { chestsFor } from './stamina-chest-rules.js'
import { ErrorCode } from './error-codes.js'
import { observeArtifactSource } from './source-diagnostics.js'
import crisisPolicy from '../configs/crisis-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const valid = (condition, message) => ensure(condition, message, ErrorCode.GameConfig)
const supported = (condition, message) => ensure(condition, message, ErrorCode.FunctionClosed)
const sorted = (ids) => [...ids].sort((a, b) => a - b)

function tokens(text, separator, message) {
    valid(typeof text === 'string', message)
    if (!text) return []
    const result = text.split(separator).map(Number)
    valid(result.every(positive), message)
    return result
}

function parameters(scene) {
    const declared = contract.model.variables
    valid(declared && typeof declared === 'object', 'Crisis blueprint variables are unavailable')
    supported(
        ['param', 'listIntParam', 'extraParam'].every((field) => !String(scene[field] ?? '').trim()),
        'Crisis scene float/list/extra execution parameters require support',
    )
    valid(typeof scene.stringParam === 'string', 'Crisis scene string parameters are malformed')
    const stringNames = new Set()
    for (const token of scene.stringParam.split('|').filter(Boolean)) {
        const [name, value, ...extra] = token.split('#')
        valid(name && value !== undefined && !extra.length && !stringNames.has(name), 'Invalid crisis string parameter')
        stringNames.add(name)
        supported(!Object.hasOwn(declared, name), 'Crisis string parameter overrides a typed execution variable')
        // Current finish_con_* entries are the dungeon target UI projection.
        // Unknown strings cannot silently change this supported graph model.
        supported(
            /^finish_con_(word|intlist)(_[0-9]+)?$/.test(name),
            'Crisis string execution parameter requires support',
        )
        if (/^finish_con_intlist/.test(name))
            valid(/^\d+(,\d+)*$/.test(value), 'Crisis target UI condition list is malformed')
    }
    const values = Object.fromEntries(Object.entries(declared).map(([name, row]) => [name, row.default]))
    for (const [field, type] of [
        ['intParam', 'int'],
        ['boolParam', 'bool'],
    ]) {
        valid(typeof scene[field] === 'string', 'Crisis scene parameter list is malformed')
        const seen = new Set()
        for (const token of scene[field].split('|').filter(Boolean)) {
            const [name, raw, ...extra] = token.split('#')
            valid(name && raw !== undefined && !extra.length && !seen.has(name), 'Invalid crisis scene parameter')
            seen.add(name)
            supported(declared[name]?.type === type, 'Crisis scene parameter requires a new execution model')
            const value = type === 'bool' ? (raw === 'true' ? true : raw === 'false' ? false : null) : Number(raw)
            valid(type === 'bool' ? typeof value === 'boolean' : uint(value), 'Invalid typed crisis parameter')
            values[name] = value
        }
    }
    for (const [name, row] of Object.entries(declared))
        valid(
            row.type === 'bool' ? typeof values[name] === 'boolean' : row.type === 'int' && uint(values[name]),
            'Invalid crisis blueprint variable default',
        )
    supported(!values.isBossOnly, 'Boss-only crisis graph execution requires a separate model')
    return values
}

function requireAutomaticTransition() {
    supported(
        crisisPolicy.enabled &&
            crisisPolicy.approved &&
            crisisPolicy.origin === 'LOCAL' &&
            crisisPolicy.missingBossTrigger === 'automatic-after-two-waves' &&
            crisisPolicy.approvedChoices?.missingBossTrigger === crisisPolicy.missingBossTrigger,
        'Crisis automatic boss transition requires an approved local policy',
    )
}

// The Tables provider owns a snapshot. Only successful static plans are
// shared. Combat state, story phase and reward receipts belong to the run.
const plans = new WeakMap()
export function crisisBlueprintPlan(tables, scene, crisisRow) {
    let byScene = plans.get(tables)
    const cached = byScene?.get(scene)
    if (cached && cached.entry === crisisRow) {
        if (cached.plan.story.transition === 'automatic-after-two-waves') requireAutomaticTransition()
        return cached.plan
    }
    const plan = compileCrisisBlueprint(tables, scene, crisisRow)
    if (!byScene) plans.set(tables, (byScene = new WeakMap()))
    byScene.set(scene, { entry: crisisRow, plan })
    return plan
}

// Compile the current serial-tag graph against live tables. Build/package and
// graph hashes document provenance; they do not whitelist a client version.
function compileCrisisBlueprint(tables, scene, crisisRow) {
    valid(
        contract.schemaVersion === 1 &&
            contract.kind === 'current-crisis-serial-tags-v1' &&
            contract.policy?.origin === 'LOCAL' &&
            observeArtifactSource('crisis-blueprint-stages.js:contract', () => contract),
        'Current crisis execution contract is malformed',
    )
    const model = contract.model
    valid(
        Array.isArray(model.serial) &&
            model.serial.length === 9 &&
            model.tagWithoutObjects === 'immediate-complete' &&
            model.markerObjectType === 13 &&
            model.chestObjectType === 33 &&
            model.markerInteractAction === 10019 &&
            model.timer?.type === 1 &&
            model.timer.mode === 2 &&
            model.timer.unit === 'seconds' &&
            model.timer.expireFlow === null &&
            model.groupObjectTypes?.join(',') === '50,51,53',
        'Current crisis execution model is damaged',
    )
    const city = scene && tables.find('world_city', scene.mapId),
        front = scene && tables.find('world_blueprint', scene.blueprintId),
        server = scene && tables.find('world_blueprint', scene.serverBlueprintId)
    valid(
        scene &&
            scene.id === scene.mapId &&
            positive(scene.id) &&
            crisisRow &&
            positive(crisisRow.id) &&
            tables.find('dungeon_crisiscrusade', crisisRow.id)?.dungeonId === crisisRow.dungeonId &&
            tables.find('dungeon', crisisRow.dungeonId) &&
            city?.type === 12,
        'Crisis route identity is unavailable',
    )
    supported(
        front?.path === contract.source.front.declaredPath && server?.path === contract.source.server.declaredPath,
        'Crisis front/server blueprint pair requires support',
    )
    supported(
        [front, server].every(
            (row) =>
                row.paramTemplate === 0 &&
                ['param', 'intParam', 'boolParam', 'stringParam'].every((field) => !String(row[field] ?? '').trim()),
        ),
        'Crisis blueprint parameter templates require support',
    )
    const params = parameters(scene),
        rows = tables.get(`worldmap_${scene.id}`),
        rowById = new Map(),
        spawners = new Map(),
        tags = new Map(),
        indexed = []
    valid(Array.isArray(rows) && rows.length > 0, 'Crisis scene objects are unavailable')
    for (const row of rows) {
        // A map export may carry a few rows of another map. WorldObjectCatalog
        // never resolves them here either.
        if (row.cityId !== scene.id) continue
        valid(positive(row.id) && !rowById.has(row.id), 'Invalid crisis world object')
        const spawner = tables.find('world_spawner', row.spawnerId)
        valid(spawner && uint(spawner.objectType) && [0, 1].includes(row.initStatus), 'Invalid crisis object source')
        rowById.set(row.id, row)
        spawners.set(row.id, spawner)
        for (const tag of tokens(row.commonTag, '|', 'Invalid crisis object tag')) {
            const members = tags.get(tag) ?? []
            members.push(row)
            tags.set(tag, members)
        }
        const entries = String(row.expandParams ?? '')
            .split('|')
            .filter((part) => part.toLowerCase().startsWith('autobattleindex#'))
        valid(entries.length <= 1, 'Crisis object has duplicate stage indices')
        if (entries.length) {
            const pair = entries[0].split('#'),
                index = Number(pair[1])
            valid(pair.length === 2 && positive(index), 'Invalid crisis stage index')
            indexed.push({ index, type: spawner.objectType, row })
        }
    }
    indexed.sort((a, b) => a.index - b.index)
    valid(new Set(indexed.map((row) => row.index)).size === indexed.length, 'Duplicate crisis stage order')
    const boxes = chestsFor(tables, 4, crisisRow.dungeonId)
    valid(boxes.length === 1 && boxes[0].worldmapcityid === scene.id, 'Crisis chest route is ambiguous or missing')
    const box = boxes[0],
        chestBlueprint = tables.find('world_blueprint', box.blueprint),
        chest = indexed.find((stage) => stage.row.id === box.worldmapid)
    supported(chestBlueprint?.path === contract.source.chest.declaredPath, 'Crisis chest execution requires support')
    valid(chest?.type === model.chestObjectType, 'Crisis chest stage is unavailable')
    const active = new Set([...rowById.values()].filter((row) => row.initStatus === 0).map((row) => row.id)),
        stages = [],
        visibility = [],
        completed = new Set(),
        groupTypes = new Set(model.groupObjectTypes)
    const byTag = (name) => {
        valid(positive(params[name]), 'Crisis graph tag variable is invalid')
        return tags.get(params[name]) ?? []
    }
    const createTag = (name) => byTag(name).forEach((row) => active.add(row.id))
    const removeTag = (name) => byTag(name).forEach((row) => active.delete(row.id))
    const complete = (members) => {
        for (const row of members) {
            completed.add(row.id)
            valid([0, 1].includes(row.keepOnComplete), 'Invalid crisis object completion visibility')
            if (!row.keepOnComplete) active.delete(row.id)
        }
    }
    const snapshot = (stage, combatIds = groupTypes.has(stage.type) ? [stage.row.id] : []) => ({
        index: stage.index,
        active_ids: sorted(active),
        combat_ids: combatIds,
    })
    const waitTag = (name) => {
        const members = byTag(name)
        // Current CheckWorldMapObjectCompleteByTag0603032a returns true when
        // the city's table has no matching objects; no fabricated completion.
        if (!members.length) return null
        supported(members.length === 1, 'Multi-object crisis tag stages require support')
        const stage = indexed.find((entry) => entry.row.id === members[0].id)
        supported(stage, 'Crisis wait object has no supported stage index')
        supported(stage.type === model.markerObjectType || groupTypes.has(stage.type), 'Unknown crisis wait type')
        supported(!completed.has(stage.row.id), 'Repeated crisis wait object requires support')
        stages.push(stage)
        visibility.push(snapshot(stage))
        complete(members)
        return stage
    }
    let timerStart
    for (const step of model.serial) {
        createTag(step.wall)
        if (step.music) createTag(step.music)
        createTag(step.tag)
        const stage = waitTag(step.tag)
        if (step.timerStartAfter) {
            supported(stage?.type === model.markerObjectType, 'Crisis timer has no interaction start source')
            valid(timerStart === undefined, 'Duplicate crisis timer start')
            timerStart = stage.index
        }
        removeTag(step.wall)
    }
    const boss = model.boss
    supported(positive(params[boss.enabled]), 'Crisis no-boss branch requires support')
    createTag(boss.triggerTag)
    const marker = waitTag(boss.triggerTag),
        trigger = rowById.get(params[boss.triggerId]),
        bossRow = rowById.get(params[boss.relativeId]),
        point = tables.find('world_borthpos', params[boss.pointId])
    const automatic = !marker && params[boss.triggerId] === 0
    if (automatic) requireAutomaticTransition()
    supported(automatic || (marker && trigger), 'Crisis boss interaction marker is missing or inconsistent')
    supported(
        !automatic ||
            (stages.length === 3 &&
                stages[0].type === model.markerObjectType &&
                stages.slice(1).every((stage) => groupTypes.has(stage.type))),
        'Crisis automatic transition requires the supported two-wave serial route',
    )
    valid(
        (automatic || (marker?.type === model.markerObjectType && marker.row === trigger)) &&
            bossRow &&
            point?.cityId === scene.id &&
            positive(params[boss.storyId]) &&
            tables.find('story', params[boss.storyId]),
        'Crisis boss story route is invalid',
    )
    const interactIds = automatic
            ? []
            : String(trigger.interactOptions || spawners.get(trigger.id).interactOps)
                  .split('|')
                  .map(Number),
        interactions = interactIds
            .map((id) => tables.find('world_interact', id))
            .filter((row) => row?.interactAction === model.markerInteractAction)
    valid(automatic || interactions.length === 1, 'Crisis boss marker interaction is ambiguous')
    const range = automatic ? undefined : interactions[0].interactRange,
        xyz = automatic ? undefined : String(trigger.position).split('|').map(Number)
    valid(
        automatic || (Number.isFinite(range) && range > 0 && xyz.length === 3 && xyz.every(Number.isFinite)),
        'Invalid crisis story position',
    )
    createTag(boss.enemyTag)
    createTag(boss.wallTag)
    const bossStage = waitTag(boss.enemyTag)
    valid(bossStage?.row === bossRow && groupTypes.has(bossStage.type), 'Crisis boss actor does not match its tag')
    const bossVisibility = visibility.at(-1),
        storyPending = { ...bossVisibility, active_ids: [...bossVisibility.active_ids], combat_ids: [] }
    createTag(boss.portalTag)
    createTag(boss.musicWin)
    active.add(chest.row.id)
    stages.push(chest)
    visibility.push(snapshot(chest, []))
    supported(
        stages.length === indexed.length && stages.every((stage, index) => stage.row.id === indexed[index].row.id),
        'Crisis stage order does not match the supported serial graph',
    )
    const victory = String(scene.victoryCondition).split('#').map(Number)
    supported(
        victory.length === 5 && victory[0] === 2500 && victory[1] === 0 && victory[2] === 0 && victory[4] === 1,
        'Crisis victory selector requires support',
    )
    valid(victory[3] === bossRow.id, 'Crisis victory object does not match its final boss')
    const victoryObjects = stages
        .filter((stage) => groupTypes.has(stage.type))
        .map((stage) => {
            const group = tables.find('world_enemy_group', stage.row.expandId),
                enemies = tokens(String(group?.enemyList ?? ''), '|', 'Invalid crisis enemy group')
            valid(enemies.length > 0 && enemies.length <= 24, 'Crisis enemy group is unavailable')
            return { objectId: stage.row.id, count: enemies.length }
        })
    return {
        stages,
        victoryObjects,
        final_victory_ids: [bossRow.id],
        story: {
            map_id: scene.id,
            story_id: params[boss.storyId],
            boss_id: bossRow.id,
            point_id: point.id,
            transition: automatic ? 'automatic-after-two-waves' : 'interaction',
            marker_index: automatic ? bossStage.index : marker.index,
            ...(automatic
                ? { predecessor_index: stages.at(-3).index }
                : {
                      trigger_id: trigger.id,
                      marker_id: marker.row.id,
                      range: range * 100,
                      pos: { x: Math.round(xyz[0] * 100), y: Math.round(xyz[1] * 100), z: Math.round(xyz[2] * 100) },
                  }),
            boss_index: bossStage.index,
            mid_run: true,
            local_transport: contract.policy.storyTransport,
        },
        timer: {
            start_marker_index: timerStart,
            stop_index: chest.index,
            limit: params[model.timer.totalTime],
            unit: 'seconds',
            timeout_failure_proven: false,
        },
        visibility: {
            stages: visibility,
            story_pending: storyPending,
            complete: { active_ids: sorted(active), combat_ids: [] },
        },
    }
}
