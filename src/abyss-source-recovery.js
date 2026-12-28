import { createHash } from 'node:crypto'
import { abyssModeLevels, abyssRoute, abyssRotation } from './abyss-catalog.js'
import { clearAbyssRuntime } from './abyss-flow.js'
import { restoreDungeonParty } from './dungeon-party-return.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { noticeSourceFingerprint } from './source-diagnostics.js'

// A retired entry or a changed room identity cannot resume against unrelated
// current enemies. Preserve the entire old attempt and its earned receipts;
// return to its recorded entrance without synthesizing a new win/checkpoint.
export function recoverRetiredAbyssRun(tables, state, now) {
    const run = state.abyssRun
    if (!run) return false
    const positive = (n) => Number.isSafeInteger(n) && n > 0
    ensure(
        [1, 2, 3].includes(run.mode) &&
            positive(run.level_id) &&
            Array.isArray(run.rooms) &&
            run.rooms.length > 0 &&
            run.rooms.every(
                (room) => room && positive(room.dungeon_id) && positive(room.map_id) && positive(room.point_id),
            ),
        'Malformed saved abyss source identity',
        ErrorCode.GameConfig,
    )
    const rotation = run.mode === 3 ? abyssRotation(tables, now) : null,
        levels =
            run.mode === 3
                ? String(rotation?.level ?? '')
                      .split('|')
                      .filter(Boolean)
                      .map(Number)
                : abyssModeLevels(tables, run.mode, now).levels,
        level = tables.find('abbys_level', run.level_id)
    let reason =
        run.mode === 3 && rotation?.id !== run.rotation_id
            ? 'retired-rotation'
            : !levels.includes(run.level_id) || level?.mode !== run.mode
              ? 'retired-level-entry'
              : null
    if (!reason) {
        const dungeons = String(level.dungeonId).split('|').map(Number)
        if (dungeons.length !== run.rooms.length || dungeons.some((id, i) => id !== run.rooms[i].dungeon_id))
            reason = 'changed-level-rooms'
        else
            for (let i = 0; i < dungeons.length; i++) {
                const { route } = abyssRoute(tables, dungeons[i]),
                    room = run.rooms[i]
                if (
                    route.map_id !== room.map_id ||
                    route.point_id !== room.point_id ||
                    JSON.stringify(route.object_ids) !== JSON.stringify(room.object_ids)
                ) {
                    reason = 'changed-scene-route'
                    break
                }
            }
    }
    if (!reason) return false
    const target = run.return_world
    ensure(
        target && [1, 3, 7].includes(tables.find('world_city', target.map_id)?.type),
        'Retired abyss entrance configuration unavailable',
        ErrorCode.InstanceSceneConfNotExist,
    )
    ensure(
        target.pos &&
            ['x', 'y', 'z'].every((key) => Number.isSafeInteger(target.pos[key])) &&
            Array.isArray(run.heroes) &&
            Array.isArray(run.pets) &&
            [...run.heroes, ...run.pets].every(
                (actor) =>
                    actor &&
                    typeof actor.guid === 'string' &&
                    /^\d+$/.test(actor.guid) &&
                    BigInt(actor.guid) < 1n << 64n,
            ) &&
            run.heroes.every((actor) => BigInt(actor.guid) >> 56n === 30n) &&
            run.pets.every((actor) => BigInt(actor.guid) >> 56n === 31n) &&
            (!run.previous_manager || (run.previous_manager.type === 7 && Array.isArray(run.previous_manager.groups))),
        'Malformed retired abyss entrance or copy identities',
        ErrorCode.GameConfig,
    )
    const old = structuredClone(run),
        record =
            run.mode === 3
                ? state.abyss?.rotation?.id === run.rotation_id
                    ? state.abyss.rotation.levels?.[run.level_id]
                    : null
                : state.abyss?.modes?.[run.mode]?.levels?.[run.level_id],
        key = createHash('sha256').update(JSON.stringify(old)).digest('hex'),
        archive = ((state.compatibilityDiagnostics ??= {}).abyssSources ??= {})
    archive[key] ??= { reason, time: now, run: old, progress: structuredClone(record ?? null) }
    Object.assign(state.world, structuredClone(target))
    const login = { state, tables, now, push: () => {} }
    const exit = clearAbyssRuntime(login, { checkpoint: false })
    restoreDungeonParty(login, exit.party)
    noticeSourceFingerprint('saved-abyss-entry', key, reason)
    return true
}
