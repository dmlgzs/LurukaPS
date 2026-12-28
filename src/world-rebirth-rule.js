import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const caches = new WeakMap()
// Shared current spawner grammar. The parameter's seconds interpretation is
// the user's approved LOCAL rule; other rebirth kinds keep separate models.
export function timedSpawnerRebirth(tables, spawnerId) {
    const spawner = tables.find('world_spawner', spawnerId)
    ensure(spawner, 'World rebirth spawner is missing', ErrorCode.SpawnerConfIsNull)
    ensure(typeof spawner.spawnerReborn === 'string', 'World rebirth rule is malformed', ErrorCode.GameConfig)
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    const raw = spawner.spawnerReborn.trim(),
        previous = cache.get(spawnerId)
    if (previous?.raw === raw) return previous.value
    const parts = raw.split('|')
    let value = null
    if (/^\d+$/.test(parts[0]) && Number(parts[0]) === 6) {
        const seconds = Number(parts[1])
        ensure(
            parts.length === 2 &&
                /^\d+$/.test(parts[1]) &&
                Number.isSafeInteger(seconds) &&
                seconds > 0 &&
                seconds <= 0xffffffff,
            'Timed world rebirth parameter is malformed',
            ErrorCode.GameConfig,
        )
        value = Object.freeze({ type: 6, seconds })
    }
    cache.set(spawnerId, { raw, value })
    return value
}
