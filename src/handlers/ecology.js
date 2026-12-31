import { ErrorCode } from '../error-codes.js'
import { beginEcologyScope, holdEcologyEvent, lockProjection, syncEcologyLocks } from '../ecology-locks.js'
import { ensure } from './common.js'
import { advanceEcology, repeatableClaims, sweepExpiredEcology } from '../ecology-progress.js'
import { claimEcologyReward } from '../ecology-rewards.js'
import { nextWorldDailyBoundary } from '../world-daily-collections.js'
import { readDraftField } from '../dirty-rows.js'
import timeoutPolicy from '../../configs/ecology-timeout-policy.json' with { type: 'json' }

const maps = new WeakMap()
const empty = { rows: [], ids: [], groups: [] }

function chooseTemplate(c, row) {
    const choices = String(row.templateList || '')
        .split('|')
        .filter(Boolean)
        .map((part) => {
            const [weight, id, ...extra] = part.split('#').map(Number)
            ensure(
                !extra.length && Number.isSafeInteger(weight) && weight > 0 && c.tables.find('world_eep_template', id),
                'Invalid ecology template configuration',
                ErrorCode.WorldInvalidEcologyConfig,
            )
            return { weight, id }
        })
    const total = choices.reduce((n, x) => n + x.weight, 0)
    ensure(total > 0 && total <= 0x7fffffff, 'Invalid ecology template weights', ErrorCode.WorldInvalidEcologyConfig)
    if (choices.length === 1) return choices[0].id
    let draw = c.randomInt(total)
    return choices.find((choice) => (draw -= choice.weight) < 0).id
}

// A due claim or daily group change needs a writable transaction even when
// the previous poll and the new one share a cached player generation.
export function stableEcology(tables, state, now, scope) {
    if (!state || timeoutPolicy.enabled) return false
    const ledger = readDraftField(state, 'ecology')
    if (!Array.isArray(ledger?.visible) || ledger.next_group_at <= now) return false
    const config = maps.get(tables)?.get(state.world.map_id)
    if (!config) return !ledger.visible.length
    const { visible, events, progress } = ledger
    const { rows, ids, validLists, paidRows } = config
    if (!validLists.has(visible)) {
        if (ids.length !== visible.length || !ids.every((id, i) => visible[i] === id)) return false
        if (Object.isFrozen(visible)) validLists.add(visible)
    }
    if (!events) return false
    // V5 publishes immutable event dictionaries independently of their
    // receipts. Cache only the matching table rows, never a cooldown decision.
    let paid = paidRows.get(events)
    if (!paid) {
        paid = []
        let immutable = Object.isFrozen(events)
        for (const row of rows) {
            const event = events[row.id]
            if (!event) return false
            if (event.status === 1) paid.push(row)
            immutable &&= Object.isFrozen(event)
        }
        if (immutable) paidRows.set(events, paid)
    }
    return !paid.some((row) => {
        const event = events[row.id]
        return (
            repeatableClaims(row, event, progress?.[row.id], now) && !holdEcologyEvent(scope, state.world.map_id, event)
        )
    })
}

function publish(c, scene) {
    const current = maps.get(c.tables)?.get(c.state.world.map_id) ?? empty
    const { rows, ids, groups } = current
    if (scene && !ids.length) return
    const previous = readDraftField(c.state, 'ecology')
    // Until a scene snapshot has been published, an early reset is a full
    // recovery request. Once initialized, 9193 normally only receives its ACK.
    const scope = scene ? undefined : c.readProjection?.(lockProjection)
    if (!scene && previous?.next_group_at > c.now && stableEcology(c.tables, c.state, c.now, scope)) return
    const expired = sweepExpiredEcology(c)
    const ledger = c.state.ecology ?? { events: {}, visible: [] }
    const sameMap = ids.length === ledger.visible.length && ids.every((id, i) => ledger.visible[i] === id)
    const grouped = scene || (sameMap && ledger.next_group_at !== undefined)
    const full = scene || !grouped || timeoutPolicy.enabled || ledger.next_group_at <= c.now
    const removed = sameMap ? [] : ledger.visible.filter((id) => !ids.includes(id))
    const reopened = [],
        updates = []
    let next
    for (const row of rows) {
        const id = row.id,
            old = ledger.events[id]
        const claims = old && repeatableClaims(row, old, ledger.progress?.[id], c.now)
        if (old && (!claims || holdEcologyEvent(scope, c.state.world.map_id, old))) continue
        next ??= { ...ledger, events: { ...ledger.events }, progress: { ...ledger.progress } }
        const template_id = chooseTemplate(c, row)
        // Existing saves without a generation are generation zero on the wire.
        const generation = ((old?.generation ?? 0) + 1) >>> 0 || 1
        const event = {
            id,
            template_id,
            step: 0,
            status: 0,
            timestamp: 0,
            triggertimes: old?.triggertimes ?? 0,
            generation,
        }
        next.events[id] = event
        updates.push(event)
        if (claims) {
            reopened.push(id)
            next.progress[id] = {
                template_id,
                last_step: 0,
                terminal_reports: 0,
                ready: false,
                claimed: false,
                claim_count: claims,
            }
        }
    }
    // The client applies additions before deletions inside one 9190.
    if (reopened.length)
        c.pushBefore('CSProtoWorldEcologySync', { event_data: [], del_event: reopened, group_data: [], del_group: [] })
    const group_data = []
    if (grouped && full) {
        // LOCAL group metadata only. A new day never resets a claim or rerolls an unfinished event.
        const boundary = nextWorldDailyBoundary(c.tables, c.now - 2)
        if (boundary !== null) {
            const next_time = boundary + 2
            if (ledger.next_group_at !== next_time) next = { ...(next ?? ledger), next_group_at: next_time }
            for (const group of groups) group_data.push({ ...group, next_time })
        }
    }
    if (next || !sameMap || !previous || expired) {
        next = { ...(next ?? ledger), visible: [...ids], refreshed_at: c.now }
        if (!grouped) delete next.next_group_at
        c.state.ecology = next
    }
    if (full || updates.length)
        c.pushBefore('CSProtoWorldEcologySync', {
            ...(full && { full: true }),
            event_data: full ? ids.map((id) => (next ?? ledger).events[id]) : updates,
            del_event: removed,
            group_data,
            del_group: [],
        })
}

export function startSceneEcology(c) {
    return beginEcologyScope(c, !!maps.get(c.tables)?.has(c.state.world.map_id))
}

export function publishSceneEcology(c) {
    publish(c, true)
}

export function registerEcology(on, tables) {
    on('WorldEcologyLockSync', syncEcologyLocks)
    on('WorldEcologyStep', advanceEcology)
    on('WorldEcologyGetReward', claimEcologyReward)
    const configs = new Map()
    for (const [map_id, rows] of Map.groupBy(tables.get('world_eep'), (row) => row.worldMapID)) {
        const groups = Array.from(
            Map.groupBy(rows, (row) => row.group),
            ([group_id, items]) => ({
                map_id,
                group_id,
                id_list: items.map((row) => row.id),
            }),
        )
        configs.set(map_id, {
            rows,
            ids: rows.map((row) => row.id),
            groups,
            validLists: new WeakSet(),
            paidRows: new WeakMap(),
        })
    }
    maps.set(tables, configs)
    on('WorldEcologyReset', (c) => {
        publish(c, false)
        return {}
    })
}
