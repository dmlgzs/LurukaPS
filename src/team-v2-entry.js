import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { startEntrust } from './handlers/entrust.js'
import { entrustMultiSnapshot } from './entrust.js'

// Atomic scene preparation/publishing adapter. This is not by itself a full
// public backend:individual exit,failure and new-connection admission still
// have to be composed before exposing the lobby's Ready/Start capability.
export function enterPreparedTeamV2Run(teams, c, room) {
    ensure(
        teams.db.inTransaction && typeof c.editPlayer === 'function',
        'Shared entry requires editable participant drafts in one transaction',
        ErrorCode.GameConfig,
    )
    const states = new Map(
            room.members.map((member) => [member.id, member.id === c.id ? c.state : c.editPlayer(member.id)]),
        ),
        admission = teams.runs.admit(c, room, { states, publishRoom: false }),
        plans = []
    c.sharedTeamStates = states
    for (const member of admission.run.members) {
        const state = states.get(member.id),
            emit = (name, value) => teams.notify(c, member.id, name, value),
            context = {
                ...c,
                id: member.id,
                state,
                previousMapId: state.world.map_id,
                combatSessionId: teams.connectionKey(member.id),
                sharedTeamRuns: teams.runs,
                sharedTeamStates: states,
                // worldSync publishes the canonical initial NPC snapshot;
                // this worker is not Game's ordinary one-account snapshot tail.
                combatSnapshotsHandled: false,
                pushBefore: emit,
                push: emit,
            }
        plans.push(
            startEntrust(context, admission.compiled.definition.configId, false, admission.compiled.definition.kind, {
                deferPublish: true,
            }),
        )
    }
    const bound = teams.runs.bindScenes(c),
        personal = states.get(c.id).entrust.run,
        multi = entrustMultiSnapshot(personal, bound.run.members.length),
        saved = teams.commitRoom(
            c,
            {
                ...bound.room,
                state: 4,
                members: bound.room.members.map((member) => ({ ...member, play: true })),
                // Reuse the emulator's existing single-line dungeon snapshot.
                // This does not claim an official external shard allocator.
                play: { map_id: bound.run.map_id, line_id: multi.line_id },
            },
            0,
            { states, publish: false },
        )
    // Current9510 rebuilds the complete battle roster. Full0 must install
    // play data before reason8 enters loading;9103 follows that dependency.
    for (const plan of plans) plan.publishDungeon()
    teams.publish(c, saved, 0, { states })
    teams.publish(c, saved, 8, { states })
    for (const plan of plans) {
        plan.publishScene()
        plan.publishBattle()
    }
    return { run: bound.run, room: saved, states }
}
