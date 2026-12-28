import { createHash } from 'node:crypto'
import routes from '../configs/story-campaign-scenes.json' with { type: 'json' }
import { storyCampaignConfig } from './story-campaign.js'
import { exitStoryCampaign } from './handlers/story-campaign.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Only a positively identified former no-task stage route now owned by a
// current dungeon_task chain. Do not translate old waves into new task wins.
export function recoverSupersededStoryCampaign(c) {
    const { tables, state } = c,
        run = state.storyCampaign
    if (
        !run ||
        run.status !== 2 ||
        run.stage_conditions !== true ||
        !Array.isArray(run.task_ids) ||
        run.task_ids.length !== 0 ||
        run.map_id !== state.world.map_id
    )
        return false
    const historical = routes.find((row) => row.dungeon_id === run.dungeon_id),
        mapping = tables.get('dungeon_task').find((row) => row.dungeonId === run.dungeon_id)
    if (historical?.mode !== 'stage_conditions' || historical.source !== 'compatibility_override' || !mapping)
        return false
    const current = storyCampaignConfig(tables, run.group_id, run.difficulty),
        scenes = current.scenes.map((row) => row.scene.id)
    ensure(
        current.dungeon.id === run.dungeon_id &&
            current.taskMapping &&
            current.taskIds.length > 0 &&
            current.stageConditions === false &&
            Array.isArray(run.scenes) &&
            same(run.scenes, historical.scene_ids) &&
            same(run.scenes, scenes) &&
            run.scenes.includes(run.map_id) &&
            Array.isArray(run.completed_scenes) &&
            run.completed_scenes.length < run.scenes.length &&
            same(run.completed_scenes, run.scenes.slice(0, run.completed_scenes.length)) &&
            !run.completed_scenes.includes(run.map_id),
        'Saved campaign source differs from superseded stage route',
        ErrorCode.GameConfig,
    )
    // An already-owned current task must be recovered by its own task contract,
    // never silently abandoned under the older no-task interpretation.
    if (state.tasks.some((task) => current.taskIds.includes(task.task_id))) return false
    const saved = run.return_world
    ensure(
        object(saved) &&
            positive(saved.map_id) &&
            positive(saved.point_id) &&
            object(saved.pos) &&
            ['x', 'y', 'z'].every((key) => Number.isSafeInteger(saved.pos[key])) &&
            Number.isFinite(saved.angle),
        'Malformed superseded campaign return snapshot',
        ErrorCode.GameConfig,
    )
    const point = tables.find('world_borthpos', saved.point_id),
        city = tables.find('world_city', saved.map_id)
    ensure(point, 'Superseded campaign return entrance unavailable', ErrorCode.NotFoundBirthPoint)
    ensure(city, 'Superseded campaign return map unavailable', ErrorCode.NoWorldCityConf)
    ensure(
        point.cityId === saved.map_id && city.type === 1 && !scenes.includes(saved.map_id),
        'Superseded campaign return references do not identify an exterior entrance',
        ErrorCode.GameConfig,
    )
    // Reuse that same declared entrance using its current table coordinates.
    // The prior recorded position remains intact in the complete archive.
    const target = tables.position(point)
    ensure(
        ['map_id', 'point_id', 'area_id'].every((key) => positive(target[key])) &&
            tables.find('world_area', target.area_id)?.sceneId === target.map_id &&
            ['x', 'y', 'z'].every((key) => Number.isSafeInteger(target.pos[key])),
        'Malformed current campaign return position or area reference',
        ErrorCode.GameConfig,
    )
    const snapshot = {
        run: structuredClone(run),
        world: structuredClone(state.world),
        worldObjects: structuredClone(
            Object.fromEntries(
                Object.entries(state.worldObjects ?? {}).filter(([key]) =>
                    scenes.some((map) => key.startsWith(map + ':')),
                ),
            ),
        ),
        combat: structuredClone(state.combat ?? null),
    }
    const key = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'),
        diagnostics = state.compatibilityDiagnostics
    ensure(
        (diagnostics === undefined || object(diagnostics)) &&
            (diagnostics?.storyCampaignSources === undefined || object(diagnostics.storyCampaignSources)),
        'Malformed saved campaign source archive',
        ErrorCode.GameConfig,
    )
    const archive = diagnostics?.storyCampaignSources ?? {}
    ensure(
        !archive[key] || same(archive[key].snapshot, snapshot),
        'Conflicting saved campaign source',
        ErrorCode.GameConfig,
    )
    state.compatibilityDiagnostics = {
        ...diagnostics,
        storyCampaignSources: {
            ...archive,
            [key]: archive[key] ?? {
                reason: 'superseded-untasked-stage-route',
                at: c.now,
                currentTaskIds: [...current.taskIds],
                returnPoint: target.point_id,
                snapshot,
            },
        },
    }
    state.storyCampaign = { ...run, return_world: target }
    // The incomplete route cannot enter the exit helper's verified-clear path.
    // Normal exit owns scene/mount cleanup; no completion or reward is created.
    exitStoryCampaign(c)
    return true
}
