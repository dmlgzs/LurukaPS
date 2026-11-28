import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { mallLocalTimeIds } from '../src/mall-time-policy.js'
import { configureSourceDiagnostics, noticePackageVersions } from '../src/source-diagnostics.js'

test('current mall package multiplicity does not warn while distinct changed revisions remain visible once', () => {
    const config = configuration(),
        warnings = [],
        tables = new Tables(config.tables)
    configureSourceDiagnostics(config, { warn: (line) => warnings.push(line) })
    try {
        assert(mallLocalTimeIds(tables).size > 0)
        assert(
            !warnings.some((line) => line.includes('mall-time:packages')),
            'three identical current packages are one source label',
        )
        noticePackageVersions('package-diagnostic-order', 'old|new', ['new', 'old', 'old'])
        assert(!warnings.some((line) => line.includes('package-diagnostic-order')))
        noticePackageVersions('package-diagnostic-change', 'old', ['new', 'old', 'old'])
        noticePackageVersions('package-diagnostic-change', 'old', ['old', 'new'])
        const changed = warnings.filter((line) => line.includes('package-diagnostic-change'))
        assert.equal(changed.length, 1)
        const record = JSON.parse(changed[0].slice('[source-version] '.length))
        assert.equal(record.actual, 'new|old')
        assert.equal(record.action, 'validate-referenced-data')
    } finally {
        configureSourceDiagnostics(config)
    }
})
