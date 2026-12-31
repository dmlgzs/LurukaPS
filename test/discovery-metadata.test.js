import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { configuration, tableHotRevision, discoveryHotRevision } from '../src/config.js'
import { createDiscoverySelector } from '../src/discovery-selection.js'
import { tableExportManifest } from '../src/table-source.js'
import { readAppConfig, signBody, discoveryMetadata } from '../../azurjs/scripts/query-cbt3-discovery.js'
test('signed CBT3 query uses exact UTF8 JSON bytes and refuses an unsuccessful configuration update', () => {
    const raw = '{"timestamp":123,"lang":"chs"}'
    assert.equal(
        signBody(raw, 'test-secret'),
        createHash('sha256')
            .update(raw + 'test-secret')
            .digest('hex'),
    )
    assert.notEqual(signBody(raw, 'test-secret'), signBody(raw + ' ', 'test-secret'))
    assert.throws(
        () => discoveryMetadata({ code: 150002 }, { code: 0, data: { cdn: 'https://example.test' } }, 'source'),
        /unchanged/,
    )
    const c = configuration()
    assert.equal(c.hotRevision, discoveryHotRevision('obt'))
    assert.equal(c.discoveryProfile, 'obt')
    assert.equal(c.jobName, 'OB1-Client-AllPlatform-Release-V1.0.0')
    assert.equal(c.version, '1.0.0.30')
    assert.equal(c.cdnUrl, 'https://prod-patch-all-p3-cn.manjuu.com/project-3/')
    assert.equal(c.serverState, 0)
    assert.equal(c.clientChannel, 'ob1.0')
    assert.equal(c.serverName, 'ob1.0_LurukaPS')
})
test('appConfig reader checks Unity TextAsset length without requiring a running client', () => {
    // Real appConfig is exercised by the saved successful script request; malformed
    // extent is rejected here before any signing or network operation.
    const dir = fs.mkdtempSync(new URL('./discovery-reader-', import.meta.url))
    const file = dir + '/resources.assets'
    try {
        fs.writeFileSync(
            file,
            Buffer.concat([Buffer.from([255, 255, 255, 127]), Buffer.from('{"innerRegionConfig":{}}')]),
        )
        assert.throws(() => readAppConfig(file), /length/)
    } finally {
        fs.unlinkSync(file)
        fs.rmdirSync(dir)
    }
})

test('CBT3 discovery remains an explicit profile and unsupported profiles are rejected', () => {
    const saved = process.env.LURUKAPS_DISCOVERY_PROFILE
    try {
        process.env.LURUKAPS_DISCOVERY_PROFILE = 'cbt3'
        const legacy = configuration()
        assert.equal(legacy.discoveryProfile, 'cbt3')
        assert.equal(legacy.jobName, 'CBT3-Client-PC-Release-V0.3.0')
        assert.equal(legacy.version, '0.3.0.6')
        assert.equal(legacy.hotRevision, discoveryHotRevision('cbt3'))
        process.env.LURUKAPS_DISCOVERY_PROFILE = '../unexpected'
        assert.throws(() => configuration(), /Invalid discovery profile/)
    } finally {
        if (saved === undefined) delete process.env.LURUKAPS_DISCOVERY_PROFILE
        else process.env.LURUKAPS_DISCOVERY_PROFILE = saved
    }
})

test('discovery targets stay independent of table revisions, exports and both override namespaces', () => {
    const dir = fs.mkdtempSync(new URL('./discovery-tables-', import.meta.url)),
        tables = path.join(dir, 'Tables'),
        parentIndex = path.join(dir, 'tables_index.json'),
        localIndex = path.join(tables, 'tables_index.json'),
        names = ['LURUKAPS_TABLES', 'LURUKAPS_HOT_REVISION', 'AZUR_HOT_REVISION'],
        saved = names.map((name) => process.env[name]),
        fallback = discoveryHotRevision(configuration().discoveryProfile)
    const write = (file, hotRevision) =>
        fs.writeFileSync(
            file,
            JSON.stringify({
                complete: true,
                tables: [{ name: 'sentinel', file: 'Tables/sentinel.json' }],
                packageVersions: {
                    static_package: '111',
                    raw_base_package: '999',
                    raw_streaming_package: '998',
                    raw_nostreaming_package: '997',
                    default_package: '222',
                },
                hotRevision,
            }),
        )
    fs.mkdirSync(tables)
    try {
        process.env.LURUKAPS_TABLES = tables
        process.env.LURUKAPS_HOT_REVISION = '9.9.9.9.9'
        process.env.AZUR_HOT_REVISION = '8.8.8.8.8'
        write(parentIndex, '11.22.33.44.55')
        assert.deepEqual(
            tableExportManifest({ dir: tables }).packageVersions,
            {
                raw_base_package: '999',
                raw_streaming_package: '998',
                raw_nostreaming_package: '997',
            },
            'asset package labels must not change persisted table provenance',
        )
        assert.equal(
            tableHotRevision(tables),
            '11.22.33.44.55',
            'read the exported field without assembling package labels',
        )
        write(parentIndex, '111.222.333.444.555')
        assert.equal(tableHotRevision(tables), '111.222.333.444.555', 'refresh metadata after an export')
        write(localIndex, '41.42.43.44.45')
        assert.equal(tableHotRevision(tables), '41.42.43.44.45', 'support an index inside the table directory')
        const select = createDiscoverySelector(configuration())
        for (const profile of ['obt', 'jp-pc', 'cbt3']) {
            const target = discoveryHotRevision(profile)
            const stale = target.split('.')[0] + '.1.2.3.4'
            write(localIndex, stale)
            assert.equal(configuration().hotRevision, fallback)
            assert.equal(select(stale).config.hotRevision, target)
            assert.equal(select(undefined).config.hotRevision, fallback)
        }
        write(localIndex, undefined)
        assert.equal(configuration().hotRevision, fallback, 'old indexes retain the original JSON fallback')
        write(localIndex, 'invalid')
        assert.equal(configuration().hotRevision, fallback, 'malformed revisions cannot replace the JSON fallback')
        fs.unlinkSync(localIndex)
        fs.unlinkSync(parentIndex)
        assert.equal(configuration().hotRevision, fallback, 'missing metadata does not gate server startup')
        for (const profile of ['obt', 'cbt3'])
            assert(
                Object.hasOwn(
                    JSON.parse(fs.readFileSync(new URL(`../configs/discovery-${profile}.json`, import.meta.url))),
                    'hotRevision',
                ),
            )
    } finally {
        names.forEach((name, index) =>
            saved[index] === undefined ? delete process.env[name] : (process.env[name] = saved[index]),
        )
        for (const file of [localIndex, parentIndex]) if (fs.existsSync(file)) fs.unlinkSync(file)
        fs.rmdirSync(tables)
        fs.rmdirSync(dir)
    }
})
