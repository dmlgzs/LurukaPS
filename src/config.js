import fs from 'node:fs'
import path from 'node:path'
import { runtimeBase, resourcePath } from './runtime-paths.js'
import { randomBytes } from 'node:crypto'
export const base = runtimeBase
// Prefer the project namespace while retaining existing deployment settings.
const environment = (name) => process.env[name.replace(/^AZUR_/, 'LURUKAPS_')] ?? process.env[name]
export function tableDirectory(root = base) {
    const configured = environment('AZUR_TABLES')
    if (configured) return configured
    const local = path.resolve(root, 'Tables'),
        parent = path.resolve(root, '../Tables')
    // Select a whole export, including its sibling Config/Task and manifest.
    // An incomplete local export must fail validation, not borrow parent data.
    return path.join(fs.existsSync(local) || !fs.existsSync(parent) ? local : parent, 'Tables')
}
const tableVersions = new Map()
export function tableHotRevision(directory) {
    const root = path.resolve(directory),
        file = [path.join(root, 'tables_index.json'), path.join(root, '../tables_index.json')].find((candidate) =>
            fs.existsSync(candidate),
        )
    if (!file) return undefined
    const stat = fs.statSync(file),
        cached = tableVersions.get(file)
    if (cached?.mtime === stat.mtimeMs && cached.size === stat.size) return cached.revision
    const source = JSON.parse(fs.readFileSync(file, 'utf8')).hotRevision,
        revision = typeof source === 'string' && /^\d+(\.\d+){4}$/.test(source) ? source : undefined
    tableVersions.set(file, { mtime: stat.mtimeMs, size: stat.size, revision })
    return revision
}
function port(name, fallback) {
    const v = Number(environment(name) ?? fallback)
    if (!Number.isInteger(v) || v < 0 || v > 65535) throw Error(`Invalid ${name}`)
    return v
}
function integer(name, fallback) {
    const v = Number(environment(name) ?? fallback)
    if (!Number.isInteger(v)) throw Error(`Invalid ${name}`)
    return v
}
export const discoveryProfiles = Object.freeze(['cbt3', 'obt', 'jp-pc'])
export function discoveryConfiguration(profile = 'obt') {
    if (!discoveryProfiles.includes(profile)) throw Error('Invalid discovery profile')
    return JSON.parse(fs.readFileSync(resourcePath(`configs/discovery-${profile}.json`), 'utf8'))
}
export function discoveryHotRevision(profile) {
    return discoveryConfiguration(profile).hotRevision
}
export function discoverySettings(profile, tables, { useTableVersion = true } = {}) {
    const discovery = discoveryConfiguration(profile)
    return {
        discoveryProfile: profile,
        zoneId: discovery.zoneId,
        buildPipe: discovery.buildPipe,
        serverState: discovery.serverState ?? 0,
        clientChannel: discovery.channel ?? '',
        serverHotTag: discovery.serverHotTag,
        version: environment('AZUR_VERSION') || discovery.version,
        hotRevision: (useTableVersion ? tableHotRevision(tables) : undefined) ?? discovery.hotRevision,
        isForceHot:
            environment('AZUR_FORCE_HOT') === undefined ? discovery.isForceHot : environment('AZUR_FORCE_HOT') === '1',
        packageUrl: environment('AZUR_PACKAGE_URL') || discovery.pkgUrl,
        cdnUrl: environment('AZUR_CDN_URL') || discovery.cdn,
        cdnBackupUrls: discovery.cdnBak,
        releaseHotHistory: discovery.releaseHotHis,
        jobName: environment('AZUR_JOB_NAME') || discovery.jobName,
        serverName:
            environment('AZUR_SERVER_NAME') || (discovery.channel ? `${discovery.channel}_LurukaPS` : 'LurukaPS'),
    }
}
export function loadProductionWorkPolicy(file, { optional = false } = {}) {
    if (typeof file !== 'string' || !file.trim()) throw Error('Invalid production work policy file')
    if (optional && !fs.existsSync(file)) return undefined
    const policy = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (
        !policy ||
        typeof policy !== 'object' ||
        Array.isArray(policy) ||
        policy.reviewOnly !== false ||
        policy.humanApproved !== true
    )
        throw Error('Production work runtime policy has not been approved; review drafts are not activated')
    return policy
}
export function configuration({ adminByDefault = false, recordSlowRequests = false } = {}) {
    const discoveryProfile = environment('AZUR_DISCOVERY_PROFILE') || 'obt',
        tables = tableDirectory()
    const discovery = discoverySettings(discoveryProfile, tables)
    const policyFile = environment('AZUR_PRODUCTION_WORK_POLICY_FILE'),
        productionWorkPolicy = loadProductionWorkPolicy(
            policyFile ?? resourcePath('configs/production-work-policy.json'),
            { optional: policyFile === undefined },
        )
    const homeAutomationPolicy = JSON.parse(
        fs.readFileSync(resourcePath('configs/home-automation-policy.json'), 'utf8'),
    )
    // The CLI opts into the default listener; embedded callers retain explicit
    // control over management ports instead of opening one during test setup.
    const journalMode = environment('AZUR_JOURNAL_MODE') || 'wal'
    if (journalMode !== 'wal' && journalMode !== 'delete') throw Error('Invalid AZUR_JOURNAL_MODE')
    const adminSetting = environment('AZUR_ADMIN_ENABLED'),
        adminEnabled = adminSetting === undefined ? adminByDefault : adminSetting === '1',
        configuredAdminKey = environment('AZUR_ADMIN_KEY') || '',
        adminKeyGenerated = adminEnabled && !configuredAdminKey
    return {
        base,
        ...(productionWorkPolicy ? { productionWorkPolicy } : {}),
        homeAutomationPolicy,
        diagnosticsFile: environment('AZUR_DIAGNOSTICS_FILE') ?? path.join(base, 'data/protocol-errors.jsonl'),
        slowRequestFile: environment('AZUR_SLOW_REQUEST_FILE'),
        slowRequestMs: integer('AZUR_SLOW_REQUEST_MS', recordSlowRequests ? 50 : 0),
        offlinePayments: environment('AZUR_OFFLINE_PAYMENTS') !== '0',
        gmEnabled: environment('AZUR_ENABLE_GM') !== '0',
        adminEnabled,
        adminHost: environment('AZUR_ADMIN_HOST') || '127.0.0.1',
        adminPort: port('AZUR_ADMIN_PORT', 20003),
        adminKey: adminKeyGenerated ? randomBytes(32).toString('base64url') : configuredAdminKey,
        adminKeyGenerated,
        crcDelay: integer('AZUR_CRC_DELAY', 0),
        // Legacy RC4 opt-in; a valid Gate v3 hello negotiates GCM automatically.
        strongEncryption: environment('AZUR_STRONG_ENCRYPTION') === '1',
        stateFlushMs: integer('AZUR_STATE_FLUSH_MS', 5000),
        maxPendingAccounts: integer('AZUR_MAX_PENDING_ACCOUNTS', 64),
        journalMode,
        warmUp: environment('AZUR_WARMUP') !== '0',
        host: environment('AZUR_HOST') || '127.0.0.1',
        gamePort: port('AZUR_GAME_PORT', 20002),
        httpPort: port('AZUR_HTTP_PORT', 20001),
        publicHost: environment('AZUR_PUBLIC_HOST') || '127.0.0.1',
        database: environment('AZUR_DB') || path.join(base, 'data/azur.sqlite'),
        tables,
        ...discovery,
        serverTag: environment('AZUR_SERVER_TAG') || '2001',
        serverId: integer('AZUR_SERVER_ID', 320229),
        serverDescription: environment('AZUR_SERVER_DESC') || 'LurukaPS server',
        clientLogUrl: environment('AZUR_CLIENT_LOG') || '',
        maxConnections: 64,
        idleTimeout: 120000,
    }
}
