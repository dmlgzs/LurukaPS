import { discoveryProfiles, discoverySettings, tableHotRevision } from './config.js'

export const discoveryPaths = new Set([
    '/version/client/v1_0/patch',
    '/version/client/patchV1',
    '/version/client/v1_0/getcdn',
    '/version/client/getCdnV1',
    '/version/client/v1_0/getaccount',
    '/version/client/getAccountV1',
    '/version/client/v1_0/predownloadconf',
    '/version/client/preDownloadConfV1',
])

function prefix(version) {
    return typeof version === 'string' && version.length <= 128 && /^\d+(\.\d+){4}$/.test(version)
        ? version.split('.')[0]
        : undefined
}
function metadataInteger(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return undefined
    const n = Number(value)
    return Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff ? n : undefined
}

export function createDiscoverySelector(config) {
    const templates = new Map(),
        profiles = []
    for (const profile of discoveryProfiles) {
        const settings = discoverySettings(profile, config.tables, { useTableVersion: false })
        profiles.push(settings)
        const first = prefix(settings.hotRevision)
        if (!first) throw Error('Invalid discovery template resource prefix')
        // CBT3 clients can still send a historical package prefix (for
        // example1938420). Its observed release history identifies the
        // template; the response must still serve that template's latest hot.
        const versions = [settings.hotRevision, ...(settings.releaseHotHistory ?? []).map((row) => row.hotVersion)]
        for (const version of versions) {
            const key = prefix(version),
                previous = templates.get(key)
            if (!key || (previous && previous.settings.discoveryProfile !== profile))
                throw Error('Invalid or ambiguous discovery template resource prefix')
            templates.set(key, { settings, historical: key !== first })
        }
    }
    const select = (settings) => {
        const selected = settings.discoveryProfile === config.discoveryProfile ? config : { ...config, ...settings }
        const exported = tableHotRevision(config.tables)
        // Table metadata stays authoritative inside its own static-package
        // family. A CN table export cannot become the JP/CBT patch target.
        return {
            ...selected,
            hotRevision: prefix(exported) === prefix(settings.hotRevision) ? exported : settings.hotRevision,
        }
    }
    return (clientHotVersion, metadata = {}) => {
        const first = prefix(clientHotVersion),
            match = templates.get(first)
        if (match)
            return {
                config: select(match.settings),
                prefix: first,
                reason: match.historical ? 'matched-history-prefix' : 'matched-prefix',
            }
        // Native CDNSlot runs before the patch request and can omit both
        // versions/jobName. Its explicit zone/build identify JP-PC uniquely.
        // Never use UI language, source IP or a previous request's profile.
        const has = (key) => metadata[key] !== undefined && metadata[key] !== null && metadata[key] !== '',
            hasZone = has('zoneId'),
            hasBuild = has('buildPipe'),
            hasJob = has('jobName'),
            zone = metadataInteger(metadata.zoneId),
            build = metadataInteger(metadata.buildPipe),
            valid =
                (!hasZone || zone !== undefined) &&
                (!hasBuild || build !== undefined) &&
                (!hasJob || (typeof metadata.jobName === 'string' && metadata.jobName.length <= 128)),
            candidates =
                valid && (hasZone || hasJob)
                    ? profiles.filter(
                          (settings) =>
                              (!hasZone || settings.zoneId === zone) &&
                              (!hasBuild || settings.buildPipe === build) &&
                              (!hasJob || settings.jobName === metadata.jobName),
                      )
                    : []
        if (candidates.length === 1)
            return { config: select(candidates[0]), prefix: first, reason: 'matched-region-metadata' }
        const fallback = profiles.find((settings) => settings.discoveryProfile === config.discoveryProfile)
        return {
            config: fallback ? select(fallback) : config,
            prefix: first,
            reason: !valid
                ? 'invalid-region-metadata'
                : candidates.length > 1
                  ? 'ambiguous-region-metadata'
                  : clientHotVersion === undefined
                    ? 'missing-version'
                    : first
                      ? 'unknown-prefix'
                      : 'invalid-version',
        }
    }
}

export function logDiscoveryVersion(logger, path, version, hotVersion, selection, metadata = {}) {
    const text = (value) => (value === undefined ? null : typeof value === 'string' ? value.slice(0, 128) : '<invalid>')
    let servedCdnHost = null
    try {
        servedCdnHost = new URL(selection.config.cdnUrl).host
    } catch {
        /* Keep diagnostics independent of URL validation. */
    }
    const line =
        '[discovery] ' +
        JSON.stringify({
            event: 'client-version',
            path,
            clientVersion: text(version),
            clientHotVersion: text(hotVersion),
            clientZoneId: metadataInteger(metadata.zoneId) ?? null,
            clientBuildPipe: metadataInteger(metadata.buildPipe) ?? null,
            staticVersion: selection.prefix ?? null,
            profile: selection.config.discoveryProfile,
            selection: selection.reason,
            servedVersion: selection.config.version,
            servedHotVersion: selection.config.hotRevision,
            servedCdnHost,
        })
    ;(logger.info ?? logger.log)?.call(logger, line)
}
