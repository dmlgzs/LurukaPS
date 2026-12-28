import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { tableExportManifest } from './table-source.js'
import { currentSceneTrialRoster } from './current-scene-trials.js'

// Typed authored conditions select this route family. Scene and playable
// identities are joined from current tables, never a dungeon ID allowlist.
const commonBlueprint = 'Config/World/Graph/Blueprint/ast_story_dungeon_ai_common.asset'
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => Number.isSafeInteger(value) && value > 0
const placements = new WeakMap()

export function isCurrentPlayableCampaign(id, tables) {
    return /^(2525|80101)#/.test(String(tables?.find('dungeon', id)?.victoryCondition ?? ''))
}

export function currentPlayableCampaignCondition(text) {
    ensure(
        typeof text === 'string' && text.length > 0,
        'Current playable campaign condition is missing',
        ErrorCode.GameConfig,
    )
    const words = String(text ?? '').split('#'),
        values = words.map(Number)
    ensure(
        ['2525', '80101'].includes(words[0]),
        'Current playable campaign condition is unsupported',
        ErrorCode.FunctionClosed,
    )
    ensure(words.length === 3, 'Malformed current playable campaign condition shape', ErrorCode.GameConfig)
    ensure(
        words.every((word) => /^(0|[1-9]\d*)$/.test(word)) && values.every(uint),
        'Malformed current playable campaign condition',
        ErrorCode.GameConfig,
    )
    ensure(values[1] > 0 && values[2] > 0, 'Invalid current playable campaign target', ErrorCode.GameConfig)
    if (values[0] === 2525)
        ensure(
            values[2] === 1,
            'Repeated current campaign playable completion is unsupported',
            ErrorCode.FunctionClosed,
        )
    return values
}

function scorePlacement(tables, type) {
    let cache = placements.get(tables)
    if (!cache) placements.set(tables, (cache = new Map()))
    const key = `type:${type}`
    if (cache.has(key)) return cache.get(key)
    ensure(tables.find('playable_type', type), 'Campaign playable type is unavailable', ErrorCode.GameConfig)
    const manifest = tableExportManifest(tables)
    ensure(manifest, 'Current campaign requires a complete map export', ErrorCode.GameConfig)
    const candidates = []
    for (const scene of tables.get('dungeon_scene')) {
        if (
            tables.find('world_city', scene.id)?.type !== 2 ||
            tables.find('world_blueprint', scene.blueprintId)?.path !== commonBlueprint ||
            !manifest.names.has('worldmap_' + scene.id)
        )
            continue
        const rows = tables
            .get('worldmap_' + scene.id)
            .filter(
                (row) =>
                    tables.find('world_spawner', row.spawnerId)?.objectType === 101 &&
                    tables.find('playable', row.expandId)?.type === type,
            )
        if (rows.length)
            candidates.push({
                sceneId: scene.id,
                objectId: rows[0].id,
                playIds: [...new Set(rows.map((row) => row.expandId))],
            })
    }
    ensure(candidates.length > 0, 'Campaign score playable placement is missing', ErrorCode.InstanceSceneConfNotExist)
    ensure(candidates.length === 1, 'Campaign score playable placement is ambiguous', ErrorCode.GameConfig)
    cache.set(key, candidates[0])
    return candidates[0]
}

function graphPairs(text) {
    const result = new Map()
    for (const word of String(text ?? '')
        .split('|')
        .filter(Boolean)) {
        const index = word.indexOf('#'),
            key = word.slice(0, index)
        ensure(
            index > 0 && !result.has(key),
            'Malformed or duplicate current campaign graph parameter',
            ErrorCode.GameConfig,
        )
        result.set(key, word.slice(index + 1))
    }
    return result
}

function placement(tables, playId) {
    let cache = placements.get(tables)
    if (!cache) placements.set(tables, (cache = new Map()))
    if (cache.has(playId)) return cache.get(playId)
    const manifest = tableExportManifest(tables)
    ensure(manifest, 'Current campaign requires a complete map export', ErrorCode.GameConfig)
    const found = []
    for (const scene of tables.get('dungeon_scene')) {
        if (tables.find('world_city', scene.id)?.type !== 2 || !manifest.names.has('worldmap_' + scene.id)) continue
        // A declared current map file that is corrupt/missing must propagate.
        for (const row of tables.get('worldmap_' + scene.id)) {
            if (row.expandId !== playId) continue
            const spawner = tables.find('world_spawner', row.spawnerId)
            ensure(spawner, 'Current playable placement spawner is missing', ErrorCode.GameConfig)
            if (spawner.objectType !== 101) continue
            ensure(row.cityId === scene.id, 'Current playable placement scene mismatch', ErrorCode.GameConfig)
            found.push({ sceneId: scene.id, objectId: row.id })
        }
    }
    ensure(found.length > 0, 'Current campaign playable placement is missing', ErrorCode.InstanceSceneConfNotExist)
    ensure(found.length === 1, 'Current campaign playable placement is ambiguous', ErrorCode.GameConfig)
    cache.set(playId, found[0])
    return found[0]
}

export function currentPlayableCampaignRoute(tables, dungeon) {
    if (!isCurrentPlayableCampaign(dungeon?.id, tables)) return null
    const condition = currentPlayableCampaignCondition(dungeon.victoryCondition),
        selected = condition[0] === 2525 ? placement(tables, condition[1]) : scorePlacement(tables, condition[1]),
        playIds = condition[0] === 2525 ? [condition[1]] : selected.playIds.slice(),
        configs = playIds.flatMap((id) => tables.get('playable').filter((row) => row.id === id))
    ensure(
        configs.length === playIds.length && configs.every((row) => tables.find('playable_type', row.type)),
        'Current campaign playable configuration is missing or ambiguous',
        ErrorCode.GameConfig,
    )
    for (const play of configs) {
        ensure(
            uint(play.stepMax) && [0, 1].includes(play.canReset) && [0, 1].includes(play.canRestart),
            'Malformed current campaign playable lifecycle',
            ErrorCode.GameConfig,
        )
        ensure(
            play.type === 16 && positive(play.stepMax) && play.canReset === 1 && play.canRestart === 1,
            'Current campaign playable lifecycle is unsupported',
            ErrorCode.FunctionClosed,
        )
    }
    const scenes = tables.get('dungeon_scene').filter((row) => row.id === selected.sceneId)
    ensure(
        scenes.length === 1 && scenes[0].mapId === selected.sceneId,
        'Current campaign scene is missing or ambiguous',
        ErrorCode.InstanceSceneConfNotExist,
    )
    const scene = scenes[0],
        rows = tables.get('worldmap_' + scene.id)
    ensure(
        uint(scene.blueprintId) &&
            scene.blueprintId > 0 &&
            uint(scene.serverBlueprintId) &&
            uint(scene.enemyWaveSource),
        'Malformed current campaign graph references',
        ErrorCode.GameConfig,
    )
    const blueprints = tables.get('world_blueprint').filter((row) => row.id === scene.blueprintId)
    ensure(
        blueprints.length > 0,
        'Current campaign blueprint reference is missing',
        ErrorCode.InstanceSceneConfNotExist,
    )
    ensure(blueprints.length === 1, 'Current campaign blueprint reference is ambiguous', ErrorCode.GameConfig)
    const blueprint = blueprints[0]
    ensure(
        typeof blueprint.path === 'string' && blueprint.path.length > 0,
        'Current campaign blueprint path is missing',
        ErrorCode.GameConfig,
    )
    ensure(
        blueprint.path === commonBlueprint && scene.serverBlueprintId === 0 && scene.enemyWaveSource === 0,
        'Current campaign graph variant is unsupported',
        ErrorCode.FunctionClosed,
    )
    const points = tables.get('world_borthpos').filter((point) => point.cityId === scene.id && point.mainPoint === 1)
    ensure(points.length === 1, 'Current campaign birth point is missing or ambiguous', ErrorCode.NotFoundBirthPoint)
    tables.position(points[0])
    const strings = graphPairs(scene.stringParam),
        targetIds = [],
        used = new Set()
    for (const [key, word] of strings) {
        const slot = /^finish_con_word(?:_(\d+))?$/.exec(key)
        if (!slot || !word) continue
        ensure(
            !slot[1] || (/^[1-9]\d*$/.test(slot[1]) && Number(slot[1]) <= 9),
            'Current campaign target slot is unsupported',
            ErrorCode.FunctionClosed,
        )
        const suffix = slot[1] ? '_' + slot[1] : '',
            values = String(strings.get('finish_con_intlist' + suffix) ?? '')
                .split(',')
                .map(Number)
        ensure(
            values.length === 5 &&
                values.every(uint) &&
                values[0] === 2500 &&
                values[1] > 0 &&
                values[2] === 0 &&
                values[3] > 0 &&
                values[4] === 1 &&
                !used.has(values[3]),
            'Invalid current campaign interaction target',
            ErrorCode.GameConfig,
        )
        const targets = rows.filter((row) => row.id === values[3] && row.spawnerId === values[1])
        ensure(
            targets.length === 1 && tables.find('world_spawner', values[1])?.objectType === 13,
            'Current campaign interaction target is missing or unsupported',
            ErrorCode.GameConfig,
        )
        used.add(values[3])
        targetIds.push(values[3])
    }
    ensure(targetIds.length > 0, 'Current campaign interaction slots are missing', ErrorCode.GameConfig)
    const ints = graphPairs(scene.intParam),
        opening = Number(ints.get('story_id_0')),
        ending = Number(ints.get('story_id_last')),
        deleteTag = Number(ints.get('deleteItemTag1'))
    ensure(
        [opening, ending, deleteTag].every((value) => uint(value) && value > 0) &&
            rows.some((row) => String(row.commonTag) === String(deleteTag)),
        'Current campaign story or cleanup binding is missing',
        ErrorCode.GameConfig,
    )
    ensure(
        !rows.some((row) => tables.find('world_spawner', row.spawnerId)?.objectType === 50),
        'Mixed combat/current-playable campaign is unsupported',
        ErrorCode.FunctionClosed,
    )
    ensure(
        uint(scene.trialsId) &&
            scene.trialsId > 0 &&
            tables.get('heropet_interim_group').filter((row) => row.id === scene.trialsId).length === 1,
        'Current campaign trial group reference is missing or ambiguous',
        ErrorCode.GameConfig,
    )
    const roster = currentSceneTrialRoster(tables, scene)
    ensure(roster, 'Current campaign scene trial roster is missing', ErrorCode.GameConfig)
    return {
        mode: 'local_playable',
        scene_ids: [scene.id],
        opening_stories: [opening],
        local_condition: condition,
        playable_ids: playIds,
        ending_story: ending,
        delete_tag: deleteTag,
        target_ids: targetIds,
        trial_group_id: roster.groupId,
        playable_object_id: selected.objectId,
        source: 'current dungeon condition + unique current playable placement and graph bindings',
    }
}

export function currentPlayableCampaignCount(tables, state) {
    const run = state.storyCampaign
    if (
        !run ||
        !isCurrentPlayableCampaign(run.dungeon_id, tables) ||
        ![2, 3].includes(run.status) ||
        run.map_id !== state.world.map_id
    )
        return 0
    const dungeon = tables.find('dungeon', run.dungeon_id)
    ensure(dungeon, 'Current campaign dungeon configuration is missing', ErrorCode.DungeonConfNotExist)
    const route = currentPlayableCampaignRoute(tables, dungeon)
    ensure(
        Array.isArray(run.local_playable_condition) &&
            JSON.stringify(run.local_playable_condition) === JSON.stringify(route.local_condition),
        'Campaign completion policy changed; quit and re-enter',
        ErrorCode.InvalidLogic,
    )
    ensure(
        run.map_id === route.scene_ids[0] && JSON.stringify(run.playable_ids) === JSON.stringify(route.playable_ids),
        'Current campaign playable bindings are damaged',
        ErrorCode.GameConfig,
    )
    ensure(positive(run.instance_id), 'Current campaign instance is missing; quit and re-enter', ErrorCode.InvalidLogic)
    const receipts = run.playable_successes
    ensure(
        receipts === undefined || (receipts && typeof receipts === 'object' && !Array.isArray(receipts)),
        'Invalid current campaign success ledger',
        ErrorCode.GameConfig,
    )
    let total = 0
    for (const playId of route.playable_ids) {
        const receipt = receipts?.[playId]
        if (receipt === undefined) continue
        ensure(
            receipt &&
                positive(receipt.instance_id) &&
                positive(receipt.attempt_id) &&
                uint(receipt.map_id) &&
                uint(receipt.play_id),
            'Invalid current campaign playable success receipt',
            ErrorCode.GameConfig,
        )
        if (receipt.instance_id !== run.instance_id || receipt.map_id !== run.map_id || receipt.play_id !== playId)
            continue
        ensure(
            positive(run.next_playable_attempt) && receipt.attempt_id <= run.next_playable_attempt,
            'Current campaign success has no accepted attempt',
            ErrorCode.GameConfig,
        )
        if (route.local_condition[0] === 2525) return 1
        ensure(uint(receipt.score), 'Current campaign playable score is missing or malformed', ErrorCode.GameConfig)
        total += receipt.score
        ensure(Number.isSafeInteger(total), 'Current campaign score exceeds numeric range', ErrorCode.GameConfig)
    }
    return total
}

export function currentPlayableCampaignSatisfied(tables, state) {
    const run = state.storyCampaign
    if (!run || !isCurrentPlayableCampaign(run.dungeon_id, tables)) return false
    const condition = currentPlayableCampaignCondition(tables.find('dungeon', run.dungeon_id).victoryCondition)
    return currentPlayableCampaignCount(tables, state) >= condition[2]
}
