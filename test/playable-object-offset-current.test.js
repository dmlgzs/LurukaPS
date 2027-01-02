import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'
import { currentPlayableObjectOffset } from '../src/current-playable-object-offset.js'
import offsets from '../configs/playable-object-offsets.json' with { type: 'json' }

test('current playable born offsets stay distinct from AOI data and reject unavailable or mismatched sources', () => {
    const tables = new Tables(configuration().tables),
        offset = currentPlayableObjectOffset(tables, 62030, 0)
    assert.deepEqual(offset, { x: Math.fround(17.3), y: 0, z: 0 })
    assert(Object.isFrozen(offset))
    const first = currentPlayableObjectOffset(tables, 3, 0),
        aoi = tables.find('playable', 3).objectAoiRanges.split('|')[0].split('#').map(Number)
    assert.deepEqual(first, { x: Math.fround(10.48), y: Math.fround(4.73), z: Math.fround(15.4) })
    assert.notDeepEqual([first.x, first.y, first.z], aoi.slice(2))
    assert.deepEqual(currentPlayableObjectOffset(tables, 523, 1), {
        x: 48.21356201171875,
        y: -0.6399993896484375,
        z: -78.78292846679688,
    })
    const fails = (play, object, code) =>
        assert.throws(
            () => currentPlayableObjectOffset(tables, play, object),
            (error) => error.code === code,
        )
    fails(60002, 0, ErrorCode.GameConfig)
    fails(62059, 0, ErrorCode.GameConfig)
    fails(62030, 0xffffffff, ErrorCode.PlayableSubPosition)
    fails(0xffffffff, 0, ErrorCode.PlayableNoConf)
    fails(62030, -1, ErrorCode.ObjParamErr)
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-playable-offset-'))
    try {
        const original = fs.readFileSync(path.join(tables.dir, 'playable.json'))
        fs.writeFileSync(path.join(directory, 'playable.json'), Buffer.concat([original, Buffer.from('\n')]))
        const changed = new Tables(directory)
        assert.throws(
            () => currentPlayableObjectOffset(changed, 62030, 0),
            (error) => error.code === ErrorCode.GameConfig,
        )
    } finally {
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
        assert(path.basename(directory).startsWith('lurukaps-playable-offset-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('every playable of the loaded tables has object positions or is a known missing asset', () => {
    const tables = new Tables(configuration().tables),
        unavailable = []
    for (const { id } of tables.get('playable'))
        try {
            currentPlayableObjectOffset(tables, id, 0xffffffff)
            assert.fail('An unknown object must be rejected')
        } catch (error) {
            // An exported playable knows that it has no such object.
            if (error.code !== ErrorCode.PlayableSubPosition) unavailable.push(id)
        }
    const missing = new Set(offsets.missing_play_ids)
    assert.deepEqual(
        unavailable.filter((id) => !missing.has(id)),
        [],
    )
    assert(offsets.plays.every((play) => !missing.has(play.id)))
})
