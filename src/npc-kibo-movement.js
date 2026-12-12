// MoveToPosBt and KiboPathMoveBt have distinct start/stop receivers.
// Their precision defaults are independent of the AI's attack-range test.
export function stopArenaMove(c, uuid, ai) {
    const pos = c.state.combat.npcDuel.in_fight[uuid]?.move?.pos
    const path = ai.move_kind !== 'entity'
    c.pushBefore(path ? 'SCProtoKiboStopMove' : 'SCProtoEntityStopMove', {
        uuid,
        target: pos,
        precision: path ? 1.5 : 0.1,
        ...(path
            ? {
                  move_action_type: ai.move_action || 1,
                  angular_velocity: ai.angular_velocity,
                  dir_change_slerp_time: ai.dir_change_slerp_time,
              }
            : {}),
    })
}

export function startArenaMove(c, actor, ai, profile, target, locked) {
    const kind = locked ? 'entity' : 'path'
    // KiboPathMoveBt.OnExecute maps wire1 to normal and wire2 to engage.
    const action = locked ? 0 : profile.engage ? 2 : 1
    if (ai.moving && ai.move_kind === kind && ai.target === target.uuid && ai.move_action === action) return
    if (ai.moving) stopArenaMove(c, actor.uuid, ai)
    const { angular_velocity, dir_change_slerp_time } = profile.policy
    c.pushBefore(locked ? 'SCProtoEntityStartMove' : 'SCProtoKiboStartMove', {
        uuid: actor.uuid,
        target: c.state.combat.npcDuel.in_fight[target.uuid].move.pos,
        target_uuid: target.uuid,
        precision: locked ? 0.1 : 1.5,
        ...(!locked ? { move_action_type: action } : {}),
        angular_velocity,
        dir_change_slerp_time,
    })
    Object.assign(ai, { moving: true, move_kind: kind, move_action: action, angular_velocity, dir_change_slerp_time })
}
