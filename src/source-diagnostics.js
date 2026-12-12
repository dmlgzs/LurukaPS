// Build/package labels are provenance, not a supported-version allowlist.
// Actual schema, field, identity and payload-integrity checks stay at callers.
const sources = new Map(),
    notices = new Set()
let context
const client = (value) => (typeof value === 'string' ? (value.match(/^\d+\.\d+\.\d+/)?.[0] ?? value) : undefined)
function metadata(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return {
        client: client(value.clientVersion ?? value.client_version ?? value.targetVersion ?? value.target_version),
        package:
            String(
                value.packageVersion ??
                    value.package_version ??
                    value.asset_version ??
                    value.table_version ??
                    (typeof value.version === 'string' && /^\d{5,}$/.test(value.version) ? value.version : ''),
            ) || undefined,
    }
}
function check(component, actual) {
    if (!context) return
    const mismatch =
        (!actual.client && !actual.package && (context.client || context.packages.size)) ||
        (actual.client && context.client && actual.client !== context.client) ||
        (actual.package && context.packages.size && !context.packages.has(actual.package))
    if (!mismatch) return
    if (context.groups) {
        const batch = context
        const label = JSON.stringify(actual)
        if (batch.reported.get(component) === label) return
        batch.reported.set(component, label)
        if (!batch.groups.size)
            queueMicrotask(() => {
                const sources = [...batch.groups.values()].map(({ actual, components }) => ({
                    ...actual,
                    count: components.size,
                }))
                batch.groups.clear()
                batch.logger?.warn?.(
                    '[source-version] ' +
                        JSON.stringify({
                            event: 'source-version-summary',
                            expected: [...batch.packages],
                            sources,
                            action: 'continue-with-structural-validation',
                        }),
                )
            })
        if (!batch.groups.has(label)) batch.groups.set(label, { actual, components: new Set() })
        batch.groups.get(label).components.add(component)
        return
    }
    const record = {
            event: 'source-version-differs',
            component,
            actual,
            expected: { client: context.client, packages: [...context.packages] },
            action: 'continue-with-structural-validation',
        },
        key = JSON.stringify(record)
    if (notices.has(key)) return
    notices.add(key)
    context.logger?.warn?.('[source-version] ' + key)
}
export function observeArtifactSource(component, getSource) {
    let source
    try {
        source = typeof getSource === 'function' ? getSource() : getSource
    } catch {
        source = undefined
    }
    const actual = metadata(source)
    sources.set(component, actual)
    check(component, actual)
    return !!source && typeof source === 'object' && !Array.isArray(source)
}
// Compiled artifacts may bind several independent inputs under a sources map.
// Observe each input, retaining its identity and the existing missing-label warning.
export function observeArtifactSources(component, sourceMap) {
    if (!sourceMap || typeof sourceMap !== 'object' || Array.isArray(sourceMap))
        return observeArtifactSource(component, sourceMap)
    const entries = Object.entries(sourceMap)
    if (!entries.length) return observeArtifactSource(component, sourceMap)
    let valid = true
    for (const [name, source] of entries) {
        if (!observeArtifactSource(`${component}:${name}`, source)) valid = false
    }
    return valid
}
export function configureSourceDiagnostics(config, logger = console, { summarize = false } = {}) {
    context = {
        client: client(config.version),
        packages: new Set(
            String(config.hotRevision ?? '')
                .split('.')
                .filter((s) => /^\d{5,}$/.test(s)),
        ),
        logger,
        groups: summarize ? new Map() : undefined,
        reported: summarize ? new Map() : undefined,
    }
    for (const [component, source] of sources) check(component, source)
}
export function noticeSourceFingerprint(component, expected, actual) {
    if (expected === actual) return
    const record = {
            event: 'source-catalogue-changed',
            component,
            expected,
            actual,
            action: 'validate-referenced-data',
        },
        key = JSON.stringify(record)
    if (notices.has(key)) return
    notices.add(key)
    ;(context?.logger ?? console).warn?.('[source-version] ' + key)
}

// Several manifests may share a package revision. Their multiplicity and
// enumeration order are not a source change; preserve distinct revisions.
export function noticePackageVersions(component, expected, versions) {
    const labels = (values) =>
        [...new Set(values.flatMap((value) => String(value ?? '').split('|')).filter(Boolean))].sort().join('|')
    noticeSourceFingerprint(component, labels([expected]), labels(versions))
}
