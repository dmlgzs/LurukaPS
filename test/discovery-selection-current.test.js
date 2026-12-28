import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration, discoveryConfiguration, tableHotRevision } from '../src/config.js'
import { startServer } from '../src/server.js'

test('observed CBT3 1938420 requests select the CBT3 history family and serve its latest patch, preload and CDN', async () => {
    const config = {
        ...configuration(),
        host: '127.0.0.1',
        publicHost: '127.0.0.1',
        gamePort: 0,
        httpPort: 0,
        database: ':memory:',
        diagnostics: false,
        adminEnabled: false,
    }
    const logs = [],
        server = await startServer(config, { info: (line) => logs.push(line), warn() {} })
    const template = discoveryConfiguration('cbt3')
    const body = { version: '0.3.0.6', hotVersion: '1938420.1938420.1938420.1938420.1938420' }
    assert(template.releaseHotHis.some((r) => r.hotVersion === body.hotVersion))
    const post = async (name) => {
        const res = await fetch(`http://127.0.0.1:${server.web.address().port}/version/client/${name}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
        assert.equal(res.status, 200)
        const value = await res.json()
        assert.equal(value.code, 0)
        return value.data
    }
    try {
        const patch = await post('patchV1')
        assert.equal(patch.version, '0.3.0.6')
        assert.equal(patch.hotSlots.releaseHot, template.hotRevision)
        assert.notEqual(
            patch.hotSlots.releaseHot,
            body.hotVersion,
            'recognition must not echo the old request as the target',
        )
        assert.equal(patch.jobName, template.jobName)
        assert.deepEqual(await post('preDownloadConfV1'), { jobName: template.jobName, gray: null, formal: null })
        assert.deepEqual(await post('getCdnV1'), { cdn: template.cdn, cdnBak: template.cdnBak })
        assert.equal(logs.length, 3)
        for (const line of logs) {
            const event = JSON.parse(line.slice(12))
            assert.equal(event.clientHotVersion, body.hotVersion)
            assert.equal(event.profile, 'cbt3')
            assert.equal(event.selection, 'matched-history-prefix')
            assert.equal(event.servedHotVersion, template.hotRevision)
        }
        assert.equal(server.store.db.prepare('SELECT count(*) AS n FROM players').get().n, 0)
    } finally {
        await server.close()
    }
})

test('HTTP discovery routes CBT3/OBT/JP-PC by client static package, logs versions without identities, and keeps fallback and peers isolated', async () => {
    const config = {
        ...configuration(),
        host: '127.0.0.1',
        publicHost: '127.0.0.1',
        gamePort: 0,
        httpPort: 0,
        database: ':memory:',
        diagnostics: false,
        adminEnabled: false,
    }
    const logs = []
    const server = await startServer(config, { info: (s) => logs.push(s), warn() {} })
    const origin = `http://127.0.0.1:${server.web.address().port}/version/client/`
    const post = async (path, body = {}) => {
        const response = await fetch(origin + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
        assert.equal(response.status, 200)
        const value = await response.json()
        assert.equal(value.code, 0)
        return value.data
    }
    try {
        const changes = server.store.db.prepare('SELECT total_changes() AS n').get().n
        const families = [
            ['cbt3', '2451868.0.0.0.0', 'patchV1', 'getCdnV1'],
            ['obt', '2868078.0.0.0.0', 'v1_0/patch', 'v1_0/getcdn'],
            ['jp-pc', '3075915.3075915.3075915.3075915.3075915', 'v1_0/patch', 'v1_0/getcdn'],
        ]
        await Promise.all(
            families.map(async ([profile, hotVersion, patchPath, cdnPath]) => {
                const template = discoveryConfiguration(profile)
                const body = {
                    version: template.version,
                    hotVersion,
                    jobName: 'untrusted-client-job',
                    account: 'must-not-log-account',
                    udid: 'must-not-log-device',
                    mac: 'must-not-log-mac',
                }
                const [patch, cdn] = await Promise.all([post(patchPath, body), post(cdnPath, body)])
                const exported = tableHotRevision(config.tables)
                const target = exported?.split('.')[0] === hotVersion.split('.')[0] ? exported : template.hotRevision
                assert.equal(patch.version, template.version)
                assert.equal(patch.latestVersion, template.version)
                assert.equal(patch.jobName, template.jobName)
                assert.equal(patch.hotSlots.releaseHot, target)
                assert.equal(patch.pkgUrl, template.pkgUrl)
                assert.equal(patch.isForceHot, template.isForceHot)
                assert.equal(patch.zoneId, template.zoneId)
                assert.equal(patch.buildPipe, template.buildPipe)
                assert.deepEqual(cdn, { cdn: template.cdn, cdnBak: template.cdnBak })
                const gate = patch.serverSlots.releaseServer.serverInfo[0]
                assert.equal(gate.addr, '127.0.0.1')
                assert.equal(gate.port, server.tcp.address().port)
                assert.equal(gate.hotTag, template.serverHotTag)
                assert.equal(gate.state, template.serverState ?? 0)
                if (template.channel) assert(gate.name.includes(template.channel))
                if (profile === 'cbt3') assert.deepEqual(patch.releaseHotHis, template.releaseHotHis)
                const entries = logs.filter((s) => s.startsWith('[discovery] ')).map((s) => JSON.parse(s.slice(12)))
                assert(
                    entries.some(
                        (r) =>
                            r.profile === profile &&
                            r.clientHotVersion === hotVersion &&
                            r.clientVersion === template.version &&
                            r.selection === 'matched-prefix',
                    ),
                )
            }),
        )
        const jp = discoveryConfiguration('jp-pc'),
            body = { version: jp.version, hotVersion: '3075915.1.2.3.4' }
        assert.deepEqual(await post('v1_0/predownloadconf', body), { jobName: jp.jobName, gray: null, formal: null })
        assert.equal((await post('v1_0/getaccount', body)).zoneId, 908)
        const fallback = await post('v1_0/patch', { version: 'unknown-package', hotVersion: '9999999.1.2.3.4' })
        assert.equal(fallback.version, config.version)
        assert.equal(
            fallback.hotSlots.releaseHot,
            tableHotRevision(config.tables) ?? discoveryConfiguration(config.discoveryProfile).hotRevision,
        )
        assert.deepEqual(await post('getCdnV1'), { cdn: config.cdnUrl, cdnBak: config.cdnBackupUrls })
        assert.equal((await post('v1_0/patch', { hotVersion: 'broken\nversion' })).version, config.version)
        // A query-string version also reaches the same request-local selector.
        const query = await (await fetch(origin + 'v1_0/getcdn?hotVersion=3075915.1.2.3.4&version=1.0.0.16')).json()
        assert.equal(query.data.cdn, jp.cdn)
        assert.equal((await post('v1_0/patch', body)).hotSlots.releaseHot, jp.hotRevision)
        const entries = logs.map((s) => JSON.parse(s.slice(12)))
        assert(entries.some((r) => r.selection === 'unknown-prefix'))
        assert(entries.some((r) => r.selection === 'invalid-version'))
        assert(!JSON.stringify(logs).includes('must-not-log-'))
        assert.equal(server.store.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0)
        assert.equal(server.store.db.prepare('SELECT count(*) AS n FROM players').get().n, 0)
        assert.equal(server.store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.equal(server.store.pending.size, 0)
        assert.equal(config.discoveryProfile, configuration().discoveryProfile)
    } finally {
        await server.close()
    }
})
