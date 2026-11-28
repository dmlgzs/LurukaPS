import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { GameError, ensure } from './handlers/common.js'

const caches = new WeakMap(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    hash = (n) => typeof n === 'string' && /^[a-f0-9]{64}$/.test(n)

// Asset bornPos is NOT TDPlayable.objectAoiRanges. Current GetWorldPosition
// (0602ab4d) adds this local offset to the owning PlayableUnit.Pos. This reader
// supplies geometry only; it does not authorize a reset or infer the unit origin.
function catalogue(tables) {
    if (caches.has(tables)) return caches.get(tables)
    try {
        const data = JSON.parse(fs.readFileSync(new URL('../configs/playable-object-offsets.json', import.meta.url))),
            raw = fs.readFileSync(path.join(tables.dir, 'playable.json')),
            ids = new Set(tables.get('playable').map((row) => row.id)),
            seen = new Set(),
            result = new Map()
        ensure(
            data.format === 1 &&
                data.client_version === '1.0.0' &&
                data.package_version === '3217420' &&
                hash(data.manifest_sha256) &&
                data.playable_table_sha256 === createHash('sha256').update(raw).digest('hex') &&
                Array.isArray(data.plays) &&
                Array.isArray(data.missing_play_ids),
            'Current playable object asset source does not match',
            ErrorCode.GameConfig,
        )
        for (const play of data.plays) {
            ensure(
                ids.has(play.id) &&
                    !seen.has(play.id) &&
                    hash(play.source_sha256) &&
                    typeof play.new_framework === 'boolean' &&
                    Array.isArray(play.objects) &&
                    Array.isArray(play.ambiguous_object_ids),
                'Invalid playable object asset entry',
                ErrorCode.GameConfig,
            )
            seen.add(play.id)
            const ambiguous = new Set(play.ambiguous_object_ids),
                offsets = new Map()
            ensure(
                ambiguous.size === play.ambiguous_object_ids.length && [...ambiguous].every(uint),
                'Invalid ambiguous playable object IDs',
                ErrorCode.GameConfig,
            )
            for (const tuple of play.objects) {
                ensure(
                    Array.isArray(tuple) &&
                        tuple.length === 4 &&
                        uint(tuple[0]) &&
                        !offsets.has(tuple[0]) &&
                        !ambiguous.has(tuple[0]) &&
                        tuple.slice(1).every((n) => typeof n === 'number' && Number.isFinite(Math.fround(n))),
                    'Invalid playable object offset',
                    ErrorCode.GameConfig,
                )
                offsets.set(tuple[0], Object.freeze({ x: tuple[1], y: tuple[2], z: tuple[3] }))
            }
            result.set(play.id, { ambiguous, offsets })
        }
        for (const id of data.missing_play_ids) {
            ensure(ids.has(id) && !seen.has(id), 'Invalid missing playable source ID', ErrorCode.GameConfig)
            seen.add(id)
        }
        ensure(seen.size === ids.size, 'Incomplete playable object catalogue', ErrorCode.GameConfig)
        caches.set(tables, result)
        return result
    } catch (error) {
        if (error instanceof GameError) throw error
        throw new GameError(`Current playable object asset unavailable: ${error.message}`, ErrorCode.GameConfig)
    }
}

export function currentPlayableObjectOffset(tables, playId, objectId) {
    ensure(uint(playId) && uint(objectId), 'Invalid playable object identifiers', ErrorCode.ObjParamErr)
    ensure(tables.find('playable', playId), 'Playable configuration is unavailable', ErrorCode.PlayableNoConf)
    const play = catalogue(tables).get(playId)
    ensure(play, 'Playable object asset is not available in the current extraction', ErrorCode.GameConfig)
    ensure(!play.ambiguous.has(objectId), 'Ambiguous current playable object ID', ErrorCode.GameConfig)
    const offset = play.offsets.get(objectId)
    ensure(offset, 'Playable sub-object position is unavailable', ErrorCode.PlayableSubPosition)
    return offset
}
