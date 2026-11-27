import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { GameError, ensure } from './handlers/common.js'

const caches = new WeakMap(),
    type = 'Azur.Core.MMap.ConfigBulletConfig',
    fingerprint = '44d96de1802f17ab843795b07e29b5f8'

// Current getters06021431/06021446 and body060213e2: MMap v6,
// uint32 bulletId477,bool canBeRebound501,body502. Read the external
// current asset source once;never use a CBT3 config snapshot as fallback.
export function currentBulletCatalogue(tables) {
    if (caches.has(tables)) return caches.get(tables)
    try {
        const directory = path.resolve(tables.dir, '../Config'),
            rows = JSON.parse(fs.readFileSync(path.join(directory, 'azurconfig_tables.json'), 'utf8')).entries,
            selected = rows.filter((row) => row.typeName.split(',')[0] === type),
            sources = JSON.parse(fs.readFileSync(path.join(directory, '../decoded-sources.json'), 'utf8')),
            expected = sources.filter((row) => row.role === 'azurconfig'),
            data = fs.readFileSync(path.join(directory, 'azurconfig.dec.bytes')),
            base = 4120
        ensure(
            selected.length === 1 &&
                selected[0].fingerprint === fingerprint &&
                expected.length === 1 &&
                createHash('sha256').update(data).digest('hex') === expected[0].decodedSha256,
            'Current bullet asset source or layout does not match',
            ErrorCode.GameConfig,
        )
        ensure(data.readUInt32LE(0) === 6, 'Unsupported bullet MMap version', ErrorCode.GameConfig)
        const extent = (at, length) =>
            ensure(
                Number.isSafeInteger(at) &&
                    at >= 0 &&
                    Number.isSafeInteger(length) &&
                    length >= 0 &&
                    at + length <= data.length,
                'Invalid bullet MMap extent',
                ErrorCode.GameConfig,
            )
        const integer = (pointer, offset = 0) => {
            const at = pointer - base + offset
            extent(at, 4)
            return data.readInt32LE(at)
        }
        const dictionary = selected[0].dictionaryPointer,
            count = integer(dictionary),
            buckets = integer(dictionary, 4)
        ensure(count > 0 && buckets >= count, 'Invalid bullet MMap dictionary', ErrorCode.GameConfig)
        const keys = dictionary + 8 + buckets * 4,
            values = keys + 4 + count * 12
        ensure(
            integer(keys) === count && integer(values) === count,
            'Inconsistent bullet MMap count',
            ErrorCode.GameConfig,
        )
        extent(values - base + 4, count * 8)
        const result = new Map()
        for (let index = 0; index < count; index++) {
            const pointer = data.readUInt32LE(values - base + 4 + index * 8)
            extent(pointer - base, 502)
            const id = data.readUInt32LE(pointer - base + 477),
                flag = data.readUInt8(pointer - base + 501)
            ensure(flag === 0 || flag === 1, 'Invalid bullet rebound flag', ErrorCode.GameConfig)
            if (!id) continue // Actual current dictionary includes one unassigned placeholder.
            ensure(!result.has(id), 'Ambiguous current bullet configuration', ErrorCode.GameConfig)
            result.set(id, Object.freeze({ id, canBeRebound: flag === 1 }))
        }
        caches.set(tables, result)
        return result
    } catch (error) {
        if (error instanceof GameError) throw error
        throw new GameError(`Current bullet asset configuration unavailable: ${error.message}`, ErrorCode.GameConfig)
    }
}
