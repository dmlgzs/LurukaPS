import policy from '../configs/mall-schedule-policy.json' with { type: 'json' }
import { tableExportManifest } from './table-source.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { observeArtifactSource, noticePackageVersions } from './source-diagnostics.js'

const sources = ['mall_shop', 'mall_goods', 'mall_pay_goods', 'mall_shop_recommend']

const schedules = new WeakMap()
export function mallLocalTimeIds(tables, configured = policy) {
    const index = scheduleIndex(tables, configured)
    return index && new Set(index.ids)
}
// Only the synchronous 18030/18032 list shares this read. A new request
// still checks all source identities and lengths before reusing the index.
function scheduleIndex(tables, configured, batch) {
    if (!batch) return readScheduleIndex(tables, configured)
    return (batch.scheduleIndex ??= readScheduleIndex(tables, configured))
}
function readScheduleIndex(tables, configured) {
    ensure(
        configured?.version === 2 && typeof configured.enabled === 'boolean',
        'Invalid local mall time policy',
        ErrorCode.GameConfig,
    )
    if (!configured.enabled) return undefined
    ensure(
        configured.localStrategy === 'known-current-mall-no-expiry' &&
            configured.userApproved === true &&
            configured.notOfficial === true &&
            typeof configured.resourceVersion === 'string',
        'Unapproved local mall time policy',
        ErrorCode.GameConfig,
    )
    const manifest = tableExportManifest(tables)
    if (!manifest) return undefined
    const prior = schedules.get(tables)
    if (
        prior &&
        prior.version === configured.resourceVersion &&
        prior.sources.every(({ name, rows, length }) => tables.get(name) === rows && rows.length === length)
    )
        return prior
    observeArtifactSource('mall-time-policy', { packageVersion: configured.resourceVersion })
    noticePackageVersions(
        'mall-time:packages',
        configured.resourceVersion,
        Object.values(manifest.packageVersions ?? {}),
    )
    const ids = new Set(),
        begins = new Map(),
        refs = []
    for (const name of sources) {
        ensure(manifest.names.has(name), 'Missing current mall policy source', ErrorCode.GameConfig)
        const rows = tables.get(name)
        ensure(Array.isArray(rows), 'Invalid current mall policy source', ErrorCode.GameConfig)
        refs.push({ name, rows, length: rows.length })
        for (const [slot, row] of rows.entries()) {
            ensure(
                row && Number.isInteger(row.timelimit) && row.timelimit >= 0 && row.timelimit <= 0xffffffff,
                'Invalid mall time reference',
                ErrorCode.GameConfig,
            )
            if (row.timelimit) ids.add(row.timelimit)
            if (row.refreshType === 6 && (name === 'mall_goods' || name === 'mall_pay_goods')) {
                if (!begins.has(row.goodsId)) begins.set(row.goodsId, [])
                begins.get(row.goodsId).push({ rows, slot })
            }
        }
    }
    const index = { version: configured.resourceVersion, sources: refs, ids, begins }
    schedules.set(tables, index)
    return index
}

export function mallLocalSchedule(tables, id, configured = policy, batch) {
    return scheduleIndex(tables, configured, batch)?.ids.has(id) ? { start: 0, end: 0 } : undefined
}

export function mallBeginTimeRefreshWindow(tables, row, configured = policy, batch) {
    ensure(
        row.refreshType === 6 &&
            typeof row.refreshTypeParam === 'string' &&
            /^[1-9]\d*$/.test(row.refreshTypeParam) &&
            Number.isSafeInteger(Number(row.refreshTypeParam)),
        'Invalid BeginTime mall refresh parameter',
        ErrorCode.GameConfig,
    )
    const index = scheduleIndex(tables, configured, batch)
    ensure(
        index?.ids.has(row.timelimit) &&
            configured.beginTimeRefresh?.enabled === true &&
            configured.beginTimeRefresh.localStrategy === 'hold-until-authoritative-period' &&
            index.begins.get(row.goodsId)?.some(({ rows, slot }) => {
                const entry = rows[slot]
                return (
                    entry?.goodsId === row.goodsId &&
                    entry.refreshType === row.refreshType &&
                    entry.refreshTypeParam === row.refreshTypeParam &&
                    entry.timelimit === row.timelimit
                )
            }),
        'Mall refresh period source unavailable',
        ErrorCode.MallConfigError,
    )
    // TODO: the server supplies BeginTime's reset_time; no current client path
    // establishes what [21] means or the official period anchor. Do not infer a
    // 21-day cycle or reset saved counts using the local no-expiry window.
    return { start: 0, end: 0 }
}

export function* mallCommonTimeDefinitions(tables, configured = policy) {
    const ids = scheduleIndex(tables, configured)?.ids
    if (!ids) return
    // Native PlayerMallGoods accepts 0/0, but CommonTimeManager does not:
    // IsShopStillOnline/IsShopRecommendStillOnline require start <= now <= end.
    // The bounded display interval is local policy, not an official expiry.
    const window = configured.networkDisplayWindow
    ensure(
        window?.start === '0' &&
            typeof window.end === 'string' &&
            /^[1-9]\d*$/.test(window.end) &&
            Number.isSafeInteger(Number(window.end)) &&
            Number(window.end) <= 0xffffffff,
        'Invalid local mall common time interval',
        ErrorCode.GameConfig,
    )
    for (const id of ids)
        yield {
            time_id: id,
            start_time: window.start,
            end_time: window.end,
        }
}
