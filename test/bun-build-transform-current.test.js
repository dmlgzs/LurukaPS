import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { externalResources, dynamicEntrypoints, runtimeAssets } from '../scripts/bun-resources.mjs'
import { runtimeBase, sourceBase, resourcePath, resourceUrl, resourceJson } from '../src/runtime-paths.js'
import { sqliteNative } from '../scripts/bun-sqlite.mjs'
import fs from 'node:fs'
import os from 'node:os'
import { sourceRevision } from '../src/build-info.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('source runs fingerprint nested JavaScript changes without depending on packaged source paths', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-source-revision-'))
    try {
        fs.mkdirSync(path.join(directory, 'src/nested'), { recursive: true })
        const file = path.join(directory, 'src/nested/example.js')
        fs.writeFileSync(file, 'export const value = 1\n')
        const first = sourceRevision(directory)
        assert.match(first, /^[a-f0-9]{12}$/)
        assert.equal(sourceRevision(directory), first)
        fs.writeFileSync(path.join(directory, 'src/note.txt'), 'not executable source')
        assert.equal(sourceRevision(directory), first)
        fs.writeFileSync(file, 'export const value = 2\n')
        assert.notEqual(sourceRevision(directory), first)
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('AOT resolves the current SQLite platform export and fingerprints its native addon', () => {
    const native = sqliteNative(root)
    assert(fs.statSync(native.entry).isFile())
    assert(fs.statSync(native.binary).isFile())
    assert.equal(path.basename(native.entry), native.target + '.js')
    assert.equal(path.basename(native.binary), native.target + '.node')
    assert(native.target.endsWith('-' + process.arch))
    assert.match(native.sha256, /^[a-f0-9]{64}$/)
})
test('compiled resources route static JSON, nested policies and web templates through the resource resolver', () => {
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
    assert.equal(resourcePath('data/test.sqlite'), path.join(root, 'data/test.sqlite'))
    assert.equal(resourcePath('configs/protocol.json', os.tmpdir()), path.join(os.tmpdir(), 'configs/protocol.json'))
})

test('embedded assets include nested runtime resources and exclude data, tables and raw protobuf binaries', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-runtime-assets-'))
    try {
        for (const name of ['configs/nested', 'proto/lua/proto', 'web/assets', 'data', 'Tables'])
            fs.mkdirSync(path.join(directory, name), { recursive: true })
        const files = [
            'configs/nested/policy.json',
            'proto/lua/proto/test.proto',
            'proto/lua/proto/raw.pb',
            'web/assets/icon.svg',
            'data/test.sqlite',
            'Tables/table.json',
        ]
        for (const file of files) fs.writeFileSync(path.join(directory, file), 'test')
        assert.deepEqual(
            runtimeAssets(directory).map((file) => path.relative(directory, file).replaceAll('\\', '/')),
            ['configs/nested/policy.json', 'proto/lua/proto/test.proto', 'web/assets/icon.svg'],
        )
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
