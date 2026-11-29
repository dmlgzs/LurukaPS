import source from '../configs/current-phase-loop-exits.json' with { type: 'json' }
import fsms from '../configs/current-battle-fsm-trials.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { observeArtifactSource } from './source-diagnostics.js'
import { activeStoryGroup } from './story-battle.js'
import { WorldObjectCatalog } from './world-objects.js'
import { TaskGraphs } from './tasks.js'
import { enemyDefinition } from './enemy-state.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { boundedSet } from './combat-state.js'

const models = new WeakMap()
// LOCAL compatibility for an old phase waiting inside a count-loop after its
// own phase story has completed. Retained at the user's request until the
// replacement Break chain is complete and verified. The current local actor
// does not consume this remote-only notification: sending is not proof of stop.
// Preserve the cast for Break admission and the actual native stop callback.
export function reconcileCompletedPhaseLoop(c, request) {
    const battle = c.state.combat
    if (c.state.sharedTeamRun || battle?.map_id !== c.state.world.map_id || (request.tag ?? 0) !== 0) return
    ensure(
        source.format === 1 &&
            source.local === true &&
            observeArtifactSource('battle-phase-loop-exits', source) &&
            Array.isArray(source.profiles),
        'Battle phase loop policy is malformed',
        ErrorCode.GameConfig,
    )
    for (const profile of source.profiles) {
        if (profile.storyId !== request.story_id || profile.storyType !== (request.story_type ?? 0)) continue
        let model = models.get(c.tables)
        if (!model)
            models.set(
                c.tables,
                (model = { world: new WorldObjectCatalog(c.tables), graphs: new TaskGraphs(c.tables) }),
            )
        for (const [id, cast] of Object.entries(battle.skills ?? {})) {
            if (
                cast.skill?.skill_id !== profile.skillId ||
                cast.unit_id !== id ||
                !Number.isSafeInteger(cast.updated_at) ||
                cast.updated_at > c.now
            )
                continue
            const definition = enemyDefinition(c.tables, c.state, id),
                activation = battle.enemyActivations?.[combatEnemyRoot(id)]
            if (
                definition?.config_id !== profile.enemyId ||
                !activation?.active ||
                battle.entities?.[id]?.hp === 0 ||
                activeStoryGroup(c.tables, c.state, definition, model.world, model.graphs)?.group?.battleFsmType !==
                    profile.battleFsmType
            )
                continue
            const binding = fsms.fsms.find((row) => row.id === profile.battleFsmType),
                slot = String(c.tables.find('enemy', profile.enemyId)?.skillList ?? '')
                    .split('|')
                    .map((token) => token.split('#').map(Number))
                    .find(([slot]) => slot === profile.slot)
            ensure(
                binding?.path === profile.fsmPath &&
                    binding.graphSha256 === profile.fsmGraphSha256 &&
                    binding.assetSha256 === profile.fsmAssetSha256 &&
                    slot?.[1] === profile.skillId &&
                    c.tables.find('battle_behaviortree', profile.enemyId)?.behaviorTree === profile.behaviorPath,
                'Battle phase loop source binding changed',
                ErrorCode.GameConfig,
            )
            const key = JSON.stringify([battle.runtimeEpoch, id, profile.skillId, cast.op_time]),
                next = {
                    ...c.state.combat,
                    phaseLoopExits: { ...c.state.combat.phaseLoopExits },
                }
            c.state.combat = next
            if (next.phaseLoopExits[key]) continue
            boundedSet(
                next.phaseLoopExits,
                key,
                { story_id: profile.storyId, skill_id: profile.skillId, actor: id, time: c.now, local: true },
                64,
            )
            c.push('CSProtoSkillStopSync', { unit_id: id, skill_id: profile.skillId, op_time: String(c.now * 1000) })
        }
    }
}
