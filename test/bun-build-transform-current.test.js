import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { externalResources, dynamicEntrypoints } from '../scripts/bun-resources.mjs'
import { runtimeBase, sourceBase, resourceUrl, resourceJson } from '../src/runtime-paths.js'
import { sqliteNative } from '../scripts/bun-sqlite.mjs'
import fs from 'node:fs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('AOT resolves the current SQLite platform export and fingerprints its native addon', () => {
    const native = sqliteNative(root)
    assert(fs.statSync(native.entry).isFile())
    assert(fs.statSync(native.binary).isFile())
    assert.equal(path.basename(native.entry), native.target + '.js')
    assert.equal(path.basename(native.binary), native.target + '.node')
    assert(native.target.endsWith('-' + process.arch))
    assert.match(native.sha256, /^[a-f0-9]{64}$/)
})
test('compiled resources keep static JSON, nested policies and web templates external', () => {
    const source = [
        "import policy from '../../configs/test.json' with { type: 'json' }",
        "const file = new URL('../../configs/battle-config/' + filename, import.meta.url)",
        'const page = new URL(`../../web/${asset[0]}`, import.meta.url)',
    ].join('\n')
    const result = externalResources(source, path.join(root, 'src/handlers/example.js'), root)
    assert(result.includes('__lurukaJson("configs/test.json")'))
    assert(result.includes("__lurukaUrl('configs/battle-config/' + filename)"))
    assert(result.includes('__lurukaUrl(`web/${asset[0]}`)'))
    assert(!result.includes('../../configs'))
})

test('resource transform leaves the statically bundled writer and unrelated modules intact', () => {
    const source = "new Worker(new URL('./store-writer.js', import.meta.url), {workerData: file})"
    assert.equal(externalResources(source, path.join(root, 'src/store.js'), root), undefined)
    assert.throws(
        () =>
            externalResources(
                "import {foo} from '../configs/test.json' with {type:'json'}",
                path.join(root, 'src/test.js'),
                root,
            ),
        /Unsupported JSON import/,
    )
})

test('all literal dynamic imports and worker modules become AOT entries without feature allowlists', () => {
    const source = "await import('./storage-upgrade.js');new Worker(new URL('../scripts/check.mjs', import.meta.url))"
    const entries = dynamicEntrypoints(source, path.join(root, 'src/store.js'), root)
    assert.deepEqual([...entries], [path.join(root, 'src/storage-upgrade.js'), path.join(root, 'scripts/check.mjs')])
})

test('unbundled Node and Bun use the existing project resources and one cached JSON identity', () => {
    assert.equal(runtimeBase, root)
    assert.equal(sourceBase, root)
    assert.equal(fileURLToPath(resourceUrl('configs/protocol.json')), path.join(root, 'configs/protocol.json'))
    assert.equal(resourceJson('configs/protocol.json'), resourceJson('configs/protocol.json'))
})
