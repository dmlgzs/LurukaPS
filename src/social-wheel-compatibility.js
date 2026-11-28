import compatibility from '../configs/social-wheel-compatibility.json' with { type: 'json' }
import { socialActionIdentity, socialActionFingerprint } from './social-wheel-identity.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { observeArtifactSource, noticeSourceFingerprint } from './source-diagnostics.js'

const models = new WeakMap()
const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const rows = tables.get('social_wheel'),
        actions = socialActionIdentity(rows),
        ids = new Set(rows.map((row) => row.id))
    ensure(
        compatibility.schemaVersion === 1 &&
            compatibility.scope === 'saved-social-wheel-action-identities-only' &&
            compatibility.source?.clientVersion === 'CBT3' &&
            observeArtifactSource('social-wheel-compatibility.js:compatibility.target', () => compatibility.target) &&
            /^[a-f0-9]{64}$/.test(compatibility.source.tableSha256) &&
            Array.isArray(compatibility.mappings) &&
            compatibility.mappings.every(
                (entry) => entry && positive(entry.from) && positive(entry.to) && typeof entry.action === 'string',
            ) &&
            new Set(compatibility.mappings.map((row) => row.from)).size === compatibility.mappings.length &&
            new Set(compatibility.mappings.map((row) => row.to)).size === compatibility.mappings.length,
        'Social wheel compatibility does not match the current action catalogue',
        ErrorCode.GameConfig,
    )
    noticeSourceFingerprint(
        'social-wheel:actions',
        compatibility.target.actionFingerprint,
        socialActionFingerprint(rows),
    )
    const result = {
        version: compatibility.target.catalogVersion,
        mappings: new Map(
            compatibility.mappings
                .filter(
                    (row) =>
                        !ids.has(row.from) &&
                        actions.some((action) => action.id === row.to && action.action === row.action),
                )
                .map((row) => [row.from, row.to]),
        ),
    }
    models.set(tables, result)
    return result
}

// Pure projection: read-only visual requests must not mutate borrowed state.
// Only absent-version, proven old IDs that do not exist currently may migrate.
export function projectSavedSocialWheel(tables, data, slots) {
    const current = model(tables)
    // A catalogue label records an earlier migration; it is not a build gate.
    // Already-versioned slots keep their IDs rather than reapplying CBT3 maps.
    if (data?.catalogVersion !== undefined) return { slots, version: data.catalogVersion, needsWrite: false }
    const converted = slots.map((row) => ({ ...row, id: current.mappings.get(row.id) ?? row.id }))
    const changed = slots.some((row, index) => row.id !== converted[index].id)
    return {
        slots: converted,
        version: current.version,
        needsWrite: true,
        ...(changed && data?.legacyCatalog === undefined
            ? {
                  legacyCatalog: {
                      sourceClient: compatibility.source.clientVersion,
                      sourceTableSha256: compatibility.source.tableSha256,
                      slots: slots.map((row) => ({ ...row })),
                  },
              }
            : {}),
    }
}
