import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
// Current SceneService060287e2 -> PositionManager06029ccd/ProxyManager060285ca:
// WMCT_PLAYER19 + move_status1 transfers an existing actor in place. World
// objects and formation data belong to their own lifecycle, not this payload.
export function transferPresentation(clientTransData, pictures) {
    // Only presentation 7 supplies the ordered picture list. This is an
    // echo for the current cut, never a point unlock or persistent state.
    return {
        ...(clientTransData !== undefined && { client_trans_data: clientTransData }),
        ...(clientTransData === 7 && pictures?.length && { client_trans_pictures: pictures }),
    }
}

export function worldPositionPayload(c, clientTransData, pictures) {
    const w = c.state.world
    ensure(
        uint(c.id) &&
            c.id > 0 &&
            uint(w.map_id) &&
            w.map_id > 0 &&
            Number.isInteger(w.angle) &&
            w.angle >= -0x80000000 &&
            w.angle <= 0xffffffff &&
            uint(w.area_id) &&
            Number.isSafeInteger(c.now * 1000) &&
            c.now >= 0 &&
            w.pos &&
            ['x', 'y', 'z'].every(
                (k) => Number.isInteger(w.pos[k]) && w.pos[k] >= -0x80000000 && w.pos[k] <= 0x7fffffff,
            ),
        'World position synchronization context is malformed',
        ErrorCode.GameConfig,
    )
    // MoveInfo.angle is uint32; preserve the old encoder's signed-table-bit
    // conversion for the current negative birth rotations as well.
    const move = {
            pos: { ...w.pos },
            angle: w.angle >>> 0,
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
            ...(w.mount && w.mount !== '0' ? { mount_move: { ...move, pos: { ...move.pos } } } : {}),
        }
    return {
        cmd: 19,
        creator_id: c.id,
        map_id: w.map_id,
        player_id: c.id,
        notify_id: c.id,
        zone_id: 0,
        ...transferPresentation(clientTransData, pictures),
        map_info: { creator_id: c.id, map_id: w.map_id, exist: true, area_id: w.area_id, players: [player] },
    }
}
