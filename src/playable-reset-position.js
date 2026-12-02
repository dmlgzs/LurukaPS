import { ErrorCode } from './error-codes.js'
import { ensure, GameError } from './handlers/common.js'
import { worldCondition } from './handlers/world-objects.js'
import { nodeConditions } from './tasks.js'
import { currentPlayableObjectOffset } from './current-playable-object-offset.js'
import { resetFallRecoveryScope } from './fall-recovery.js'

const axes = ['x', 'y', 'z'],
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function position(value) {
    const components = typeof value === 'string' ? value.split('|').map(Number) : []
    ensure(
        components.length === 3 && components.every((n) => Number.isFinite(Math.fround(n))),
        'Playable base position is unavailable',
        ErrorCode.PlayableBasePosition,
    )
    return Object.fromEntries(axes.map((axis, i) => [axis, Math.fround(components[i])]))
}
function nonzero(value) {
    // Unity's zero-vector sentinel in PlayableUnit.Init; current static table
    // sources are ordinary metre coordinates, not runtime actor transforms.
    return axes.reduce((sum, axis) => sum + value[axis] ** 2, 0) >= 1e-10
}
function validReceipt(value, mapId, id) {
    ensure(
        value?.version === 1 &&
            value.play_id === id &&
            uint(value.map_id) &&
            value.origin &&
            axes.every(
                (axis) => typeof value.origin[axis] === 'number' && Number.isFinite(Math.fround(value.origin[axis])),
            ),
        'Saved playable reset origin is damaged',
        ErrorCode.GameConfig,
    )
    return value.map_id === mapId
}

export function registerPlayableResetPosition(on, tables, { world, graphs }) {
    function locate(state, id) {
        const row = tables.find('playable', id)
        ensure(row, 'Playable configuration is unavailable', ErrorCode.PlayableNoConf)
        const mapId = state.world.map_id,
            candidates = []
        for (const object of world.get('worldmap_' + mapId)) {
            if (object.cityId !== mapId || object.expandId !== id) continue
            const spawner = tables.find('world_spawner', object.spawnerId)
            ensure(spawner, 'Playable world spawner is unavailable', ErrorCode.SpawnerConfIsNull)
            if (spawner.objectType !== 101) continue
            if (
                !worldCondition(object.appearCond, state, tables) ||
                (object.disappearCond && worldCondition(object.disappearCond, state, tables))
            )
                continue
            const saved = state.worldObjects?.[`${mapId}:${object.id}`]
            if (saved?.active === false) continue
            // WorldMapMgr.CreateWorldMapUnit06027e26 passes TDWorldmap.Position.
            const root = position(object.position)
            candidates.push(nonzero(root) ? root : position(row.position))
        }
        for (const task of state.tasks ?? []) {
            const graph = graphs.get(task.task_id)
            for (const node of task.nodes)
                for (const condition of nodeConditions(graph.nodes.get(node.node_id))) {
                    const base = condition.__type_TaskConditionBaseData,
                        data = base?.__type_TaskCondCompletePlayableData,
                        creation = data?.playableData
                    if (
                        condition.conditionId === 2525 &&
                        data?.playableId === id &&
                        creation?.createNpcId === id &&
                        creation.sceneId === mapId &&
                        (!base.mapData?.sceneId || base.mapData.sceneId === mapId)
                    ) {
                        // TaskPlayableObject.CreateObjectEntity0602f0ab passes zero;
                        // it does not use TaskPlayableOverrideData.posX/Y/Z here.
                        candidates.push(position(row.position))
                    }
                }
        }
        if (!candidates.length) return null
        const first = candidates[0]
        ensure(
            !candidates.some((candidate) => axes.some((axis) => candidate[axis] !== first[axis])),
            'Playable has multiple different configured base positions',
            ErrorCode.PlayableBasePosition,
        )
        return { version: 1, play_id: id, map_id: mapId, origin: first }
    }
    // LOCAL admission lifetime: retain a known Start origin through Cancel or
    // Finish until the next full server scene/position rebuild. Graph failure
    // tips call their output before the user later confirms the reset button.
    // No request nonce exists; this is not an official anti-replay guarantee.
    function remember(state, id) {
        if (state.sharedTeamRun) return
        const old = state.playableResetOrigins?.[id]
        if (old && validReceipt(old, state.world.map_id, id)) return
        try {
            const located = locate(state, id)
            if (located) (state.playableResetOrigins ??= {})[id] = located
        } catch (error) {
            // Capturing geometry is optional for the existing Start contract.
            // Reset itself reports the exact configuration/visibility error.
            if (!(error instanceof GameError)) throw error
        }
    }
    on('PlayableResetPosition', (c, request) => {
        const id = request.play_id,
            objectId = request.object_id ?? 0,
            state = c.state,
            w = state.world
        ensure(uint(id) && id > 0 && uint(objectId), 'Invalid playable reset identity', ErrorCode.ObjParamErr)
        ensure(!state.sharedTeamRun, 'Shared playable reset is deferred', ErrorCode.FunctionClosed)
        ensure(tables.find('playable', id), 'Playable configuration is unavailable', ErrorCode.PlayableNoConf)
        let receipt = state.playableResetOrigins?.[id]
        if (receipt && !validReceipt(receipt, w.map_id, id)) receipt = null
        receipt ??= locate(state, id)
        ensure(receipt, 'Playable is not admitted in the current scene', ErrorCode.PlayableNotStart)
        const offset = currentPlayableObjectOffset(tables, id, objectId),
            destination = Object.fromEntries(
                axes.map((axis) => [
                    axis,
                    // Native ProtoHelper.ToServerPos0695f4b0 uses MULSS100
                    // then CVTTSS2SI. Preserve both float32 rounding points.
                    Math.trunc(
                        Math.fround(Math.fround(Math.fround(receipt.origin[axis]) + Math.fround(offset[axis])) * 100),
                    ),
                ]),
            )
        ensure(
            axes.every(
                (axis) =>
                    Number.isInteger(destination[axis]) &&
                    destination[axis] >= -0x80000000 &&
                    destination[axis] <= 0x7fffffff,
            ),
            'Playable reset position is out of range',
            ErrorCode.GameConfig,
        )
        ensure(
            uint(w.angle) && uint(w.area_id) && Number.isSafeInteger(c.now * 1000),
            'Playable reset movement context is malformed',
            ErrorCode.GameConfig,
        )
        ;(state.playableResetOrigins ??= {})[id] = receipt
        w.pos = destination
        resetFallRecoveryScope(state)
        const move = {
                pos: destination,
                angle: w.angle,
                area_id: w.area_id,
                move_status: 1,
                timestamp: String(c.now * 1000),
            },
            player = {
                player_id: c.id,
                move: [move],
                status: w.status ?? 0,
                mount: w.mount ?? '0',
                mount_status: w.mount_status ?? 0,
                ...(w.mount && w.mount !== '0' ? { mount_move: move } : {}),
            }
        // SceneService060287e2 -> PositionManager06029ccd and
        // ProxyManager060285ca: cmd19 + last moveStatus1 transfers in place.
        // Mirror mount/status explicitly: MyPlayerService06029933 reads them
        // even on deltas. Never resend formation, actors or all_sync here.
        c.pushWorldPosition({
            cmd: 19,
            creator_id: c.id,
            map_id: w.map_id,
            player_id: c.id,
            notify_id: c.id,
            zone_id: 0,
            map_info: { creator_id: c.id, map_id: w.map_id, exist: true, area_id: w.area_id, players: [player] },
        })
        return {}
    })
    return remember
}
