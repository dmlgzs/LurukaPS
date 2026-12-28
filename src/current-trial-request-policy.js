import { resolveCurrentTrialGroup, currentSceneTrialRoster, currentDungeonTrialTaskId } from './current-scene-trials.js'
import { TaskGraphs, asList } from './tasks.js'
import { taskOverrideNodeIds } from './task-action-data.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { currentBattleFsmTrialAdmission } from './current-battle-fsm-trials.js'

export function currentTrialAdmission(tables, state, groupId) {
    const roster = resolveCurrentTrialGroup(tables, groupId),
        scene = currentSceneTrialRoster(tables, state.world.map_id)
    const graphs = new TaskGraphs(tables)
    if (scene?.groupId === groupId) {
        return { roster, source: 'scene', taskId: currentDungeonTrialTaskId(state, graphs) }
    }
    const tasks = (state.tasks ?? []).filter((task) =>
        graphs.get(task.task_id).controllers.some((controller) => {
            const data = controller.__type_TaskTeamController
            return (
                data?.trialsId === groupId &&
                asList(data.stateScene).includes(state.world.map_id) &&
                task.nodes.some((node) => taskOverrideNodeIds(controller).includes(node.node_id))
            )
        }),
    )
    ensure(tasks.length <= 1, 'Current trial group has ambiguous active task authority', ErrorCode.GameConfig)
    if (!tasks.length) return currentBattleFsmTrialAdmission(tables, state, groupId)
    const taskId = tasks[0].task_id,
        run = state.storyCampaign
    // A dungeon-local controller replaces the scene's temporary formation;
    // it does not acquire a second lifetime owned by the internal task. The
    // controller/node/map checks above remain the authority for this request.
    const dungeonOwner =
        run?.map_id === state.world.map_id && run.task_ids?.includes(taskId)
            ? currentDungeonTrialTaskId(state, graphs)
            : undefined
    return { roster, source: 'task-controller', taskId: dungeonOwner ?? taskId }
}

export function currentTrialPetSlots(roster, resolvedHeroSlots) {
    return roster.pets.map((pet) => {
        if (pet.pos >= 0) return pet
        const automatic = roster.heroes.filter((hero) => hero.pos === -1)
        ensure(
            automatic.length === 1 && resolvedHeroSlots.has(automatic[0].id),
            'Automatic current trial pet has no unique same-source hero slot',
            ErrorCode.GameConfig,
        )
        return { ...pet, pos: resolvedHeroSlots.get(automatic[0].id) }
    })
}
