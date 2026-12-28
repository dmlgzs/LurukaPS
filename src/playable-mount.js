import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { acceptsMountStatus, mountMoveTypes } from './mounts.js'

// PlayableUnit.CheckCanStart checks the current rider before starting a
// challenge. A flying mount counts even if its last movement was on land.
export function requirePlayableEntryMount(c, playable) {
    const { world } = c.state
    if (world.status !== 1 || !world.mount || world.mount === '0') return
    const rule = c.tables.find('playable_type', playable.type)
    if (!rule) return
    ensure(!(rule.isForbidMount > 0), 'Dismount before starting this challenge', ErrorCode.MapPlayStateLimit)
    if (rule.isForbidFly > 0)
        ensure(
            world.mount_status !== 2 && !acceptsMountStatus(c.tables, c.state, 2),
            'Leave the flying mount before starting this challenge',
            ErrorCode.MapPlayStateLimit,
        )
}

// AddConditions installs 14000/14001 only for the corresponding positive
// flags. CheckCanRideMount asks about FLY and HOOKFLY, not GLIDE.
export function requirePlayableRide(c, mount) {
    const runs = readDraftField(c.state, 'playableRuns')
    if (!runs) return
    let modes
    for (const run of Object.values(runs)) {
        if (run.map_id !== c.state.world.map_id || (run.status !== 1 && run.status !== 2)) continue
        const playable = c.tables.find('playable', run.play_id)
        const rule = playable && c.tables.find('playable_type', playable.type)
        if (!rule) continue
        ensure(!(rule.isForbidMount > 0), 'This challenge does not allow riding', ErrorCode.MapPlayStateLimit)
        if (rule.isForbidFly > 0) {
            modes ??= mountMoveTypes(c.tables, mount)
            ensure(
                !modes.includes(2) && !modes.includes(6),
                'This challenge does not allow flight',
                ErrorCode.MapPlayStateLimit,
            )
        }
    }
}
