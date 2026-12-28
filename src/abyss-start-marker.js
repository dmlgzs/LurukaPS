import { abyssBattlePlan } from './abyss-battle-config.js'
import { requireAbyssRun } from './abyss-battle.js'
import { worldInteractionRange } from './world-interaction-range.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// Current SetWorldObjComplete06028101 sends the configured interaction ID in
// 9133. The admitted room's start marker is derived by abyssBattlePlan, not by
// trusting a completed world-object receipt or a client-supplied object alone.
export function abyssStartMarkerInteraction(c, row, spawner, input) {
    const run = c.state.abyssRun
    if (!run || run.map_id !== c.state.world.map_id || !input.obj?.complete) return null
    const plan = abyssBattlePlan(c.tables, run.dungeon_id)
    if (row.id !== plan.marker) return null
    requireAbyssRun(c)
    ensure(
        row.cityId === run.map_id && spawner.objectType === 13,
        'Abyss start marker source differs from its admitted room',
        ErrorCode.GameConfig,
    )
    const options = (String(row.interactOptions ?? '').trim() || String(spawner.interactOps ?? ''))
            .split('|')
            .filter(Boolean)
            .map(Number),
        actions = options.map((id) => c.tables.find('world_interact', id))
    ensure(
        options.length > 0 &&
            new Set(options).size === options.length &&
            options.every((id) => Number.isSafeInteger(id) && id > 0) &&
            actions.every(Boolean),
        'Abyss start marker interaction configuration is unavailable',
        ErrorCode.GameConfig,
    )
    ensure(
        actions.some((action) => action.interactAction === 10019),
        'Abyss start marker requires an unsupported interaction action',
        ErrorCode.FunctionClosed,
    )
    const action = actions.find((value) => value.id === input.interact_id)
    ensure(
        action?.interactAction === 10019 && (input.interact_type ?? 0) === 0,
        'Abyss start interaction does not match its configured source',
        ErrorCode.InvalidArgument,
    )
    ensure(
        ['ready', 'running', 'intro', 'won', 'lost'].includes(run.phase),
        'Abyss start marker phase is malformed',
        ErrorCode.GameConfig,
    )
    // A late duplicate must not restart the timer, restore HP, or advance waves.
    if (run.phase !== 'ready') return null
    const pos = String(row.position)
        .split('|')
        .map((value) => Math.round(Number(value) * 100))
    ensure(
        pos.length === 3 &&
            pos.every(Number.isSafeInteger) &&
            ['x', 'y', 'z'].every((axis) => Number.isSafeInteger(c.state.world.pos?.[axis])) &&
            Number.isFinite(action.interactRange) &&
            action.interactRange > 0,
        'Abyss start marker position or interaction range is malformed',
        ErrorCode.GameConfig,
    )
    const distance = ['x', 'y', 'z'].reduce((sum, axis, index) => sum + (c.state.world.pos[axis] - pos[index]) ** 2, 0)
    // Check again even for old complete/claimed markers: the generic reward
    // branch skips its range/visibility checks once a receipt already exists.
    ensure(
        distance <= worldInteractionRange(action.interactRange * 100) ** 2,
        'Abyss start marker is too far away',
        ErrorCode.InteractDistanceTooFar,
    )
    return { action }
}
