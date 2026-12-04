import { createHash } from 'node:crypto'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff
function vector(value, code) {
    ensure(
        object(value) &&
            Object.entries(value).every(
                ([key, n]) =>
                    ['x', 'y', 'z'].includes(key) && Number.isInteger(n) && n >= -0x80000000 && n <= 0x7fffffff,
            ),
        'Invalid skill position record vector',
        code,
    )
    return { ...value }
}
export function skillPositionPoint(value, code = ErrorCode.InvalidArgument) {
    ensure(
        object(value) &&
            typeof value.index === 'string' &&
            value.index.length > 0 &&
            Buffer.byteLength(value.index, 'utf8') <= 128 &&
            !value.index.includes('\0'),
        'Invalid skill position record key',
        code,
    )
    return { index: value.index, pos: vector(value.pos, code), dir: vector(value.dir, code) }
}

// Presence release/rebuild retains this identity. A new wave, source or runtime
// cannot inherit points from a preceding living instance of the same UUID.
export function skillPositionLifeScope(state, id) {
    const root = combatEnemyRoot(id),
        battle = state.combat,
        activation = root && battle?.enemyActivations?.[root],
        entity = root && battle?.entities?.[id],
        slot = root ? Number((BigInt(id) >> 32n) & 0xffffffn) : -1
    if (
        !root ||
        battle?.map_id !== state.world.map_id ||
        !positive(battle.runtimeEpoch) ||
        !activation?.active ||
        !positive(activation.generation) ||
        typeof activation.scopeKey !== 'string' ||
        !activation.scopeKey ||
        !positive(entity?.pack_id) ||
        !positive(entity.config_id) ||
        activation.packIds?.[slot] !== entity.pack_id
    )
        return null
    const terminal = battle.enemyTerminals?.[id],
        hp =
            terminal?.generation === activation.generation && terminal.pack_id === entity.pack_id
                ? terminal.hp
                : entity.hp
    if (!(hp > 0)) return null
    return JSON.stringify([
        battle.runtimeEpoch,
        root,
        activation.generation,
        activation.scopeKey,
        entity.pack_id,
        entity.config_id,
    ])
}

export function skillPositionSnapshot(c, id) {
    const world = c.state.world,
        saved = world.skillPositionRecords,
        scope = skillPositionLifeScope(c.state, id)
    if (
        c.state.sharedTeamRun ||
        !scope ||
        !saved ||
        saved.map !== world.map_id ||
        saved.epoch !== (world.eventEpoch ?? 0) ||
        typeof c.combatSessionId !== 'string' ||
        !c.combatSessionId ||
        saved.connection !== createHash('sha256').update(c.combatSessionId).digest('hex') ||
        saved.actorScopes?.[id] !== scope
    )
        return []
    const records = saved.actors?.[id]
    ensure(object(records), 'Skill position snapshot records are damaged', ErrorCode.GameConfig)
    const entries = Object.entries(records)
    ensure(entries.length <= 128, 'Skill position snapshot exceeds its budget', ErrorCode.GameConfig)
    return entries.map(([key, value]) => {
        ensure(value?.index === key, 'Skill position snapshot key is damaged', ErrorCode.GameConfig)
        return skillPositionPoint(value, ErrorCode.GameConfig)
    })
}
