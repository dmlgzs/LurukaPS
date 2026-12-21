import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration, discoveryConfiguration, discoverySettings } from '../src/config.js'
import { createDiscoverySelector } from '../src/discovery-selection.js'
import { startServer } from '../src/server.js'

test('JP-PC initial getcdn without a hotVersion selects its own CDN before patch and does not contaminate other clients', async () => {
    const source = configuration(),
        config = {
            ...source,
            ...discoverySettings('obt', source.tables),
            host: '127.0.0.1',
            publicHost: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            database: ':memory:',
            diagnostics: false,
            adminEnabled: false,
        },
        logs = [],
        server = await startServer(config, { info: (line) => logs.push(line), warn() {} }),
        origin = `http://127.0.0.1:${server.web.address().port}/version/client/`,
        jp = discoveryConfiguration('jp-pc'),
        post = async (path, body) => {
            const response = await fetch(origin + path, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
            })
            assert.equal(response.status, 200)
            const envelope = await response.json()
            assert.equal(envelope.code, 0)
            return envelope.data
        }
    try {
        const changes = server.store.db.prepare('SELECT total_changes() AS n').get().n,
            cdn = await post('v1_0/getcdn', {
                zoneId: 908,
                buildPipe: 1,
                lang: 'jp',
                jobName: '',
                account: 'do-not-log-private-account',
                udid: 'do-not-log-private-device',
            })
        assert.deepEqual(cdn, { cdn: jp.cdn, cdnBak: jp.cdnBak })
        const patch = await post('v1_0/patch', {
            version: jp.version,
            hotVersion: '3075915.3075915.3075915.3075915.3075915',
        })
        assert.equal(patch.hotSlots.releaseHot, jp.hotRevision)
        assert.deepEqual(await post('v1_0/getcdn', { zoneId: 22, buildPipe: 1, lang: 'jp', jobName: '' }), {
            cdn: config.cdnUrl,
            cdnBak: config.cdnBackupUrls,
        })
        const query = await (await fetch(origin + 'v1_0/getcdn?zoneId=908&buildPipe=1')).json()
        assert.equal(query.data.cdn, jp.cdn)
        assert.deepEqual(await post('getCdnV1', {}), { cdn: config.cdnUrl, cdnBak: config.cdnBackupUrls })
        const entries = logs.filter((line) => line.startsWith('[discovery] ')).map((line) => JSON.parse(line.slice(12)))
        assert(
            entries.some(
                (row) =>
                    row.path.endsWith('/getcdn') &&
                    row.clientHotVersion === null &&
                    row.clientZoneId === 908 &&
                    row.clientBuildPipe === 1 &&
                    row.profile === 'jp-pc' &&
                    row.servedCdnHost === new URL(jp.cdn).host &&
                    row.selection === 'matched-region-metadata',
            ),
        )
        assert(!JSON.stringify(logs).includes('do-not-log-private-'))
        assert.equal(server.store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.equal(server.store.db.prepare('SELECT count(*) AS n FROM players').get().n, 0)
    } finally {
        await server.close()
    }
})

test('discovery metadata selection keeps ambiguity and malformed hints bounded and never imports CN table revisions into JP fallback', () => {
    const config = configuration(),
        select = createDiscoverySelector(config),
        jp = discoveryConfiguration('jp-pc')
    assert.equal(select(undefined, { zoneId: [908], buildPipe: 1 }).reason, 'invalid-region-metadata')
    assert.equal(select(undefined, { lang: 'jp' }).config.discoveryProfile, config.discoveryProfile)
    assert.equal(select(undefined, { zoneId: 908, buildPipe: 2 }).config.discoveryProfile, config.discoveryProfile)
    assert.equal(select('3075915.1.2.3.4', { zoneId: 22, buildPipe: 1 }).config.discoveryProfile, 'jp-pc')
    const jpConfig = {
            ...config,
            ...discoverySettings('jp-pc', config.tables, { useTableVersion: false }),
            hotRevision: config.hotRevision,
        },
        jpFallback = createDiscoverySelector(jpConfig)(undefined)
    assert.equal(jpFallback.config.hotRevision, jp.hotRevision)
    assert.equal(jpFallback.config.cdnUrl, jp.cdn)
})
