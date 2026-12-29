import policy from '../configs/task-dungeon-resume-policy.json' with { type: 'json' }
import { currentTaskChainFinished } from './task-chain-completion.js'
import { taskPackageEligible } from './task-package-scope.js'

// LOCAL: DungeonTaskRuntime starts its exit timer only after observing an
// unfinished chain. A cold login into status 3 never observes that transition.
// Historical clears alone must never eject a player from a new attempt.
export function canResumeTaskDungeonOutside(tables, state) {
    const run = state.storyCampaign
    if (
        policy.returnWonAutoExitOnColdLogin !== true ||
        run?.status !== 3 ||
        !Array.isArray(run.task_ids) ||
        !run.task_ids.length ||
        run.map_id !== state.world.map_id ||
        state.entrust?.run ||
        state.multiCampaign ||
        state.sharedTeamRun ||
        state.abyssRun ||
        state.cultTrial ||
        run.teaching_id ||
        !Number.isSafeInteger(run.instance_id) ||
        run.instance_id <= 0 ||
        !Number.isSafeInteger(run.start_time) ||
        run.start_time <= 0 ||
        !Number.isSafeInteger(run.end_time) ||
        run.end_time < run.start_time ||
        !Array.isArray(run.scenes) ||
        !run.scenes.includes(run.map_id) ||
        !Array.isArray(run.completed_scenes) ||
        !run.scenes.every((id) => run.completed_scenes.includes(id))
    )
        return false
    const dungeon = tables.find('dungeon', run.dungeon_id)
    const mapping = tables.get('dungeon_task').find((row) => row.dungeonId === run.dungeon_id)
    const ids = run.task_ids,
        clear = state.storyCampaignClears?.[run.dungeon_id],
        proof = clear?.task_proof
    if (
        !dungeon ||
        dungeon.groupId !== run.group_id ||
        dungeon.dungeonGroupOrder !== run.difficulty ||
        tables.find('world_city', run.map_id)?.type !== 2 ||
        mapping?.autoExit !== 1 ||
        mapping.taskIds !== ids.join('|') ||
        !(clear?.count > 0) ||
        proof?.victory_task_id !== ids.at(-1) ||
        !Array.isArray(proof?.task_ids) ||
        proof.task_ids.length !== ids.length ||
        !ids.every((id, i) => proof.task_ids[i] === id) ||
        state.tasks.some((task) => ids.includes(task.task_id))
    )
        return false
    if (dungeon.victoryCondition !== `2007#${ids.at(-1)}` && !currentTaskChainFinished(tables, state, run)) return false
    for (const id of ids) {
        const config = tables.find('task', id)
        const record = state.taskRecords?.find((r) => r.task_id === id)
        const epoch = state.taskEpochs?.[id] ?? 0
        if (
            !config ||
            !taskPackageEligible(config) ||
            !(record?.count > 0) ||
            !Number.isSafeInteger(record.time) ||
            record.time < run.start_time ||
            record.time > run.end_time ||
            !Array.isArray(state.taskFinishReceipts?.[`${id}:${epoch}`])
        )
            return false
    }
    const target = run.return_world
    return (
        !!target &&
        !run.scenes.includes(target.map_id) &&
        tables.find('world_city', target.map_id)?.type === 1 &&
        (!target.point_id || tables.find('world_borthpos', target.point_id)?.cityId === target.map_id) &&
        (!target.area_id || tables.find('world_area', target.area_id)?.sceneId === target.map_id) &&
        Number.isFinite(target.angle) &&
        ['x', 'y', 'z'].every((axis) => Number.isSafeInteger(target.pos?.[axis]))
    )
}
