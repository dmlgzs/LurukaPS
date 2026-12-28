import test from 'node:test'
import assert from 'node:assert/strict'
import { forgeFixture } from './forge-progress-fixture.js'
import { tableExportManifest } from '../src/table-source.js'
import { forgeProgressValue } from '../src/forge-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('resource labels with multiple packages remain provenance while real forge claims and proven legacy keys retain their progress', () => {
    const f = forgeFixture('forge-source-labels-current'),
        manifest = tableExportManifest(f.tables),
        original = manifest.packageVersions,
        value = (state = f.state()) => forgeProgressValue(f.tables, state, [15072, 0, 100]),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    try {
        // An accepted pending job retains its original metadata after an
        // incremental manifest change. Only in-memory labels vary here.
        const oldJob = f.start(2)
        const oldSeal = structuredClone(oldJob.jobs[0].forgeProgressSource)
        manifest.packageVersions = { ...original, incrementalPart: 'obt:3217421' }
        f.due(oldJob.jobs)
        f.finish(oldJob.jobs)
        assert.equal(value(), 1)
        const oldKey = Object.keys(f.state().home.forgeProgress.sources)[0],
            oldSource = structuredClone(f.state().home.forgeProgress.sources[oldKey]),
            accepted = f.start(2),
            seal = accepted.jobs[0].forgeProgressSource
        assert.equal(seal.resourceVersion, [...new Set(Object.values(manifest.packageVersions))].sort().join('|'))
        assert(seal.resourceVersion.includes('|') && seal.resourceVersion.includes(':'))
        assert.deepEqual(oldSeal.resourceVersion, oldSource.resourceVersion)
        f.due(accepted.jobs)
        const before = f.state(),
            sql = disk(),
            finishType = f.protocol.byName.get('CSProtoProductFinish').rsp
        f.protocol.encode = function (type, ...args) {
            if (type === finishType) throw Error('forge-source-label-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.finish(accepted.jobs), /forge-source-label-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), sql)
        f.protocol.encode = encode
        f.finish(accepted.jobs)
        assert.equal(f.state().ornaments.length, 2)
        assert.equal(value(), 2)
        const ledger = structuredClone(f.state().home.forgeProgress),
            currentKey = Object.keys(ledger.sources).find((key) => key !== oldKey),
            source = ledger.sources[currentKey]
        assert.match(currentKey, /^[a-z][a-z0-9_]*$/)
        assert.equal(source.resourceVersion, seal.resourceVersion, 'raw provenance is never sanitized or rewritten')
        assert.deepEqual(ledger.sources[oldKey], oldSource)
        assert.throws(
            () => f.finish(accepted.jobs),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.equal(value(), 2)
        f.reload()
        assert.deepEqual(f.state().home.forgeProgress, ledger)
        const legacy = structuredClone(f.state()),
            legacyKey = `${source.namespace}_v${source.resourceVersion}_${source.recipeFingerprint}`
        legacy.home.forgeProgress.sources[legacyKey] = legacy.home.forgeProgress.sources[currentKey]
        delete legacy.home.forgeProgress.sources[currentKey]
        const key = Object.keys(legacy.home.forgeProgress.counts).find((key) => key.startsWith(currentKey + ':')),
            suffix = key.slice(currentKey.length)
        legacy.home.forgeProgress.counts[legacyKey + suffix] = legacy.home.forgeProgress.counts[key]
        delete legacy.home.forgeProgress.counts[key]
        const unchanged = structuredClone(legacy.home.forgeProgress)
        assert.equal(value(legacy), 2, 'old raw-label namespaces require their exact valid source proof')
        assert.deepEqual(legacy.home.forgeProgress, unchanged)
        const corrupt = structuredClone(legacy)
        corrupt.home.forgeProgress.sources[legacyKey].recipe.dropId++
        assert.throws(
            () => value(corrupt),
            (e) => e.code === ErrorCode.GameConfig,
        )
        const unknown = structuredClone(legacy)
        delete unknown.home.forgeProgress.sources[legacyKey]
        assert.throws(
            () => value(unknown),
            (e) => e.code === ErrorCode.GameConfig,
        )
    } finally {
        manifest.packageVersions = original
        f.protocol.encode = encode
        f.store.close()
    }
})
