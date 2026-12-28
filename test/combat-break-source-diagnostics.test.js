import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { configureSourceDiagnostics, observeArtifactSources } from '../src/source-diagnostics.js'

test('current break artifacts register their nested package sources before startup diagnostics', async () => {
    await import('../src/combat-break.js')
    const config = configuration(),
        warnings = [],
        logger = { warn: (line) => warnings.push(JSON.parse(line.slice('[source-version] '.length))) },
        breakWarnings = () => warnings.filter((row) => row.component.startsWith('combat-break-'))
    try {
        configureSourceDiagnostics(config, logger)
        assert.deepEqual(breakWarnings(), [], 'current package sources must not appear as missing metadata')

        configureSourceDiagnostics({ ...config, hotRevision: '99999991' }, logger)
        const changed = breakWarnings()
        assert.equal(changed.length, 6, 'each artifact retains both independently observed source packages')
        for (const row of changed) {
            assert.equal(row.actual.package, '3403586')
            assert.equal(row.event, 'source-version-differs')
            assert.equal(row.action, 'continue-with-structural-validation')
        }
        assert.deepEqual(
            changed.map((row) => row.component).sort(),
            ['combat-break-link', 'combat-break-effects', 'combat-break-catalog']
                .flatMap((component) => ['azurconfig', 'vstring'].map((role) => `${component}:${role}`))
                .sort(),
        )
    } finally {
        configureSourceDiagnostics(config, { warn() {} })
    }
})

test('nested source diagnostics retain changed and missing inputs and deduplicate repeated observations', () => {
    const config = configuration(),
        warnings = [],
        logger = { warn: (line) => warnings.push(JSON.parse(line.slice('[source-version] '.length))) },
        component = 'nested-source-boundary',
        inputs = {
            changed: { packageVersion: '99999992' },
            missing: undefined,
            matching: { packageVersion: '3403586' },
        }
    configureSourceDiagnostics(config, logger)
    try {
        assert.equal(observeArtifactSources(component, inputs), false)
        assert.equal(observeArtifactSources(component, inputs), false)
        const records = warnings.filter((row) => row.component.startsWith(component))
        assert.deepEqual(
            records.map((row) => row.component),
            [`${component}:changed`, `${component}:missing`],
        )
        assert.deepEqual(records[0].actual, { package: '99999992' })
        assert.deepEqual(records[1].actual, {})
        assert(records.every((row) => row.action === 'continue-with-structural-validation'))

        const empty = 'empty-nested-source-boundary'
        observeArtifactSources(empty, {})
        assert.deepEqual(warnings.find((row) => row.component === empty)?.actual, {})
    } finally {
        configureSourceDiagnostics(config, { warn() {} })
    }
})

test('startup groups version differences and counts each source once across repeated reads', async () => {
    const config = configuration(),
        warnings = []
    const logger = { warn: (line) => warnings.push(JSON.parse(line.slice('[source-version] '.length))) }
    const inputs = { a: { packageVersion: '98765432' }, b: { packageVersion: '98765432' } }
    try {
        configureSourceDiagnostics(config, logger, { summarize: true })
        observeArtifactSources('local-summary', inputs)
        await Promise.resolve()
        observeArtifactSources('local-summary', inputs)
        await Promise.resolve()
        assert.equal(warnings.length, 1)
        assert.equal(warnings[0].sources.find((s) => s.package === '98765432').count, 2)
    } finally {
        configureSourceDiagnostics(config, { warn() {} })
    }
})
