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

export function createDiscoverySelector(config) {
    const templates = new Map()
    for (const profile of discoveryProfiles) {
        const settings = discoverySettings(profile, config.tables, { useTableVersion: false })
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
    return (clientHotVersion) => {
        const first = prefix(clientHotVersion),
            match = templates.get(first)
        if (!match)
            return {
                config,
                prefix: first,
                reason:
                    clientHotVersion === undefined ? 'missing-version' : first ? 'unknown-prefix' : 'invalid-version',
            }
        const { settings, historical } = match
        const selected = settings.discoveryProfile === config.discoveryProfile ? config : { ...config, ...settings }
        const exported = tableHotRevision(config.tables)
        // Table metadata stays authoritative inside its own static-package
        // family. A CN table export cannot become the JP/CBT patch target.
        return {
            config: {
                ...selected,
                hotRevision: prefix(exported) === prefix(settings.hotRevision) ? exported : settings.hotRevision,
            },
            prefix: first,
            reason: historical ? 'matched-history-prefix' : 'matched-prefix',
        }
    }
}

export function logDiscoveryVersion(logger, path, version, hotVersion, selection) {
    if (version === undefined && hotVersion === undefined) return
    const text = (value) => (value === undefined ? null : typeof value === 'string' ? value.slice(0, 128) : '<invalid>')
    const line =
        '[discovery] ' +
        JSON.stringify({
            event: 'client-version',
            path,
            clientVersion: text(version),
            clientHotVersion: text(hotVersion),
            staticVersion: selection.prefix ?? null,
            profile: selection.config.discoveryProfile,
            selection: selection.reason,
            servedVersion: selection.config.version,
            servedHotVersion: selection.config.hotRevision,
        })
    ;(logger.info ?? logger.log)?.call(logger, line)
}
