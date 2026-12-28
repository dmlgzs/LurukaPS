import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const epoch = (value) => Number.isSafeInteger(value) && value >= 0
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)

// LOCAL entry/real-map-transition generation, not a nonce supplied by the
// client or proof against every late CreateBullet from an older scene.
export function advanceBulletSourceScope(state) {
    const old = state.world.bulletSourceEpoch ?? 0
    ensure(
        epoch(old) && old < Number.MAX_SAFE_INTEGER,
        'Bullet source entry generation is damaged or exhausted',
        ErrorCode.GameConfig,
    )
    state.world.bulletSourceEpoch = old + 1
}
export function currentBulletSourceScope(c) {
    const token = c.connectionKey ?? c.combatSessionId,
        world = c.state.world
    ensure(
        typeof token === 'string' && token.length > 0,
        'Bullet source connection is unavailable',
        ErrorCode.GameConfig,
    )
    ensure(
        uint(world?.map_id) && world.map_id > 0 && epoch(world.bulletSourceEpoch ?? 0) && epoch(world.eventEpoch ?? 0),
        'Bullet source scene scope is damaged',
        ErrorCode.GameConfig,
    )
    return {
        version: 1,
        map: world.map_id,
        entry: world.bulletSourceEpoch ?? 0,
        scene: world.eventEpoch ?? 0,
        connection: createHash('sha256').update(token).digest('hex'),
    }
}
export function sameBulletSourceScope(saved, current) {
    if (saved === undefined) return false
    ensure(
        object(saved) &&
            saved.version === 1 &&
            uint(saved.map) &&
            saved.map > 0 &&
            epoch(saved.entry) &&
            epoch(saved.scene) &&
            typeof saved.connection === 'string' &&
            /^[a-f0-9]{64}$/.test(saved.connection),
        'Recorded bullet source scope is damaged',
        ErrorCode.GameConfig,
    )
    return (
        saved.map === current.map &&
        saved.entry === current.entry &&
        saved.scene === current.scene &&
        saved.connection === current.connection
    )
}
