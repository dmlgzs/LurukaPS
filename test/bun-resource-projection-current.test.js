import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { compactJson, projectRuntimeResource, prepareRuntimeAssets } from '../scripts/bun-resource-projection.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

test('build compaction preserves strings, escapes, BOM and exact numeric tokens', () => {
    const source =
        '\uFEFF{\r\n "n": 18446744073709551615, "f": 1.230000e+20, "s": "a b\\n\\\" c\\\\", "u": "\\u4e2d" }\r\n'
    const compact = compactJson(source)
    assert.equal(compact, '\uFEFF{"n":18446744073709551615,"f":1.230000e+20,"s":"a b\\n\\\" c\\\\","u":"\\u4e2d"}')
    assert.deepEqual(JSON.parse(compact.slice(1)), JSON.parse(source.slice(1)))
})

test('only the three audited per-record source fields are omitted, retaining provenance and every config value', () => {
    for (const [name, field] of [
        ['current-break-catalog.json', 'source'],
        ['npc-arena-elements.json', 'sources'],
        ['npc-arena-damage.json', 'sources'],
    ]) {
        const data = {
            format: 1,
            sources: { azurconfig: { packageVersion: '35418184', sha256: 'a'.repeat(64) } },
            elements: {
                42: {
                    [field]: field === 'source' ? 'Assets/original.asset' : ['Assets/original.asset'],
                    config: { functionParams: [0, 10000, 0], injections: [{ path: 'notDelElementDataList[0]' }] },
                    additionalRuntimeField: 7,
                },
            },
            conflicts: { 53: [{ config: { snapshot: false }, sources: ['conflicting.asset'] }] },
            invalid: [{ source: 'invalid.asset' }],
        }
        const bytes = Buffer.from(JSON.stringify(data, null, 4))
        const before = hash(bytes)
        const result = projectRuntimeResource('configs/' + name, bytes)
        const expected = structuredClone(data)
        delete expected.elements[42][field]
        assert.deepEqual(JSON.parse(result.bytes), expected)
        assert.equal(result.removedSourceRecords, 1)
        assert.equal(hash(bytes), before, 'the input buffer is never modified')
        assert.deepEqual(JSON.parse(projectRuntimeResource('configs/other.json', bytes).bytes), data)
    }
})

test('protocol maps, IDL and wire metadata retain their original bytes', () => {
    const bytes = Buffer.from('{ "n": 18446744073709551615 }\r\n')
    for (const name of [
        'configs/protocol.json',
        'configs/protocol-compatibility.json',
        'configs/wire-key.json',
        'configs/wire-keys.json',
        'proto/lua/proto/Core.proto',
        'web/assets/icon.webp',
    ])
        assert.strictEqual(projectRuntimeResource(name, bytes).bytes, bytes)
})

test('temporary embedded resources preserve original files, resource paths and audited catalogue data', () => {
    const staged = prepareRuntimeAssets(root)
    try {
        assert(staged.report.enabled)
        assert(staged.report.embeddedBytes < staged.report.originalBytes)
        for (const file of staged.report.files) {
            const original = fs.readFileSync(path.join(root, file.path))
            const embedded = fs.readFileSync(path.join(root, staged.directory, file.path))
            assert.equal(hash(original), file.originalSha256)
            assert.equal(hash(embedded), file.embeddedSha256)
            assert.equal(embedded.length, file.embeddedBytes)
            if (file.removedSourceRecords) {
                const a = JSON.parse(original),
                    b = JSON.parse(embedded)
                assert.deepEqual(Object.keys(a.elements), Object.keys(b.elements))
                for (const id of Object.keys(a.elements)) assert.deepEqual(a.elements[id].config, b.elements[id].config)
                assert.deepEqual(a.sources, b.sources)
                assert.deepEqual(a.conflicts, b.conflicts)
            }
        }
        assert.deepEqual(
            fs.readFileSync(path.join(root, staged.directory, 'configs/protocol.json')),
            fs.readFileSync(path.join(root, 'configs/protocol.json')),
        )
        assert.deepEqual(
            fs.readFileSync(path.join(root, staged.directory, 'configs/protocol-compatibility.json')),
            fs.readFileSync(path.join(root, 'configs/protocol-compatibility.json')),
        )
    } finally {
        staged.cleanup()
    }
    assert(!fs.existsSync(path.join(root, staged.directory)))
})

test('reference build stages byte-exact resources and invalid catalogues fail without editing source data', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-resource-projection-'))
    try {
        for (const name of ['configs', 'proto', 'web']) fs.mkdirSync(path.join(directory, name))
        const bytes = Buffer.from('{ "test": true }\n')
        fs.writeFileSync(path.join(directory, 'configs/test.json'), bytes)
        const staged = prepareRuntimeAssets(directory, { project: false })
        try {
            assert.equal(staged.report.originalBytes, staged.report.embeddedBytes)
            assert.deepEqual(fs.readFileSync(staged.assets[0]), bytes)
        } finally {
            staged.cleanup()
        }
        assert.throws(
            () => projectRuntimeResource('configs/current-break-catalog.json', Buffer.from('{"elements":[]}')),
            /catalogue/,
        )
    } finally {
        const resolved = fs.realpathSync(directory)
        assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()))
        assert(path.basename(resolved).startsWith('lurukaps-resource-projection-'))
        fs.rmSync(resolved, { recursive: true, force: true })
    }
})
