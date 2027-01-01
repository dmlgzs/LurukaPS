import policy from '../configs/crisis-surprise-policy.json' with { type: 'json' }
import { isCrisisChallenge } from './crisis-kind.js'
import { soloDungeonHistory } from './solo-dungeon-history.js'
import { chestsFor } from './stamina-chest-rules.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { readDraftField } from './dirty-rows.js'
import { requestStateWrite } from './request-writes.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const models = new WeakMap()
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
// The middle zeroes are wildcard selectors. Do not turn a future named
// selector into an unrestricted counter.
const sources = new Map([
    [11006, ['StaminaCost', 2]],
    [12001, ['LoadGameDay', 2]],
    [12050, ['PetPvp', 2]],
    [12018, ['HomeProducts', 5]],
    [13041, ['CompleteWumiPuzzle', 4]],
    [13109, ['CatchPetGroupAdd', 4]],
    [13110, ['PetRiddingAdd', 4]],
])
function compile(tables, row, candidates) {
    const rules = String(row.conditionID)
        .split('|')
        .map((token) => token.split('#').map(Number))
    const trigger = String(row.conditionID2).split('#').map(Number)
    const [kind] = trigger,
        source = sources.get(kind)
    const ids = String(row.randomlevel).split('|').map(Number)
    if (
        !positive(row.id) ||
        !positive(row.duration) ||
        !uint(row.probability) ||
        row.probability > policy.probabilityScale ||
        row.cdtime !== 0 ||
        row.worldMapID !== 0 ||
        row.zone_rang !== 0 ||
        row.zone_center ||
        !source ||
        tables.find('common_condition', kind)?.name !== source[0] ||
        trigger.length !== source[1] ||
        !trigger.slice(1, -1).every((v) => v === 0) ||
        !positive(trigger.at(-1)) ||
        !rules.every(
            ([code, id, arg, ...extra]) =>
                !extra.length &&
                positive(id) &&
                positive(arg) &&
                ((code === 61007 && id <= arg) ||
                    (code === 12045 && tables.find('task', id)) ||
                    (code === 13044 && tables.find('dungeon_entrust', id))),
        ) ||
        !ids.every((id) => candidates.has(id)) ||
        new Set(ids).size !== ids.length
    )
        return
    return { id: row.id, kind, rules, ids, threshold: trigger.at(-1), chance: row.probability, duration: row.duration }
}
export function surpriseCatalogue(tables) {
    if (models.has(tables)) return models.get(tables)
    const candidates = new Map(),
        byKind = new Map()
    for (const row of tables.get('dungeon_crisiscrusade')) {
        if (row.difftype !== 2 || !isCrisisChallenge(row) || tables.find('dungeon', row.dungeonId)?.openType !== 5)
            continue
        candidates.set(row.dungeonId, row.id)
    }
    for (const row of tables.get('dungeon_crisiscrusade_surprise')) {
        const rule = compile(tables, row, candidates)
        if (!rule) {
            console.warn('[crisis-surprise] unsupported trigger', row.id)
            continue
        }
        if (!byKind.has(rule.kind)) byKind.set(rule.kind, [])
        byKind.get(rule.kind).push(rule)
    }
    const durations = new Map()
    for (const rules of byKind.values())
        for (const rule of rules)
            for (const id of rule.ids) durations.set(id, Math.max(durations.get(id) ?? 0, rule.duration))
    const model = { byKind, candidates, durations }
    models.set(tables, model)
    return model
}
// 9512 can retain a star mask and score after the timed instance is
// gone. Neither value proves a completed local run or a paid chest.
export function captureCrisisOpenings(tables, rows, at, now, gridQuery = false) {
    const { candidates, durations } = surpriseCatalogue(tables)
    const open = {},
        history = {}
    for (const row of rows) {
        const id = row.dungeon_id,
            end = row.enable_end_time ?? 0,
            star = row.star ?? 0,
            score = row.score ?? 0
        if (!candidates.has(id) || !uint(end) || !uint(star) || star > 7 || !uint(score)) continue
        if (row.stage_id && row.stage_id !== candidates.get(id)) continue
        if (![0, 4].includes(row.status ?? 0)) continue
        let duration = durations.get(id)
        // Only widen the import bound for verified shared routes. Fresh
        // openings always use the loaded trigger duration, even after import.
        const compat = policy.gridCapture
        if (gridQuery && compat && duration === compat.fromSeconds && compat.dungeonIds.includes(id))
            duration = compat.maxSeconds
        // A copy may resume a live window but may never restart its duration.
        if (duration && end > at && end > now && end <= Math.min(at, now) + duration) open[id] = end
        if (!row.status && (star || score || (end && end <= now)))
            history[id] = { star, score, end: end <= now ? end : 0 }
    }
    if (Object.keys(open).length || Object.keys(history).length) return { version: 1, counts: {}, open, history }
}

function eligible(state, rules) {
    for (const [kind, id, arg] of rules) {
        if (kind === 61007) {
            const level = state.player.basic_info.lv
            if (!(level >= id && level <= arg)) return false
        } else if (kind === 12045) {
            if (!taskNodeFinishedCurrentAttempt(state, id, arg)) return false
        } else if (!((readDraftField(state, 'entrust')?.records?.[id]?.entrust_star ?? 0) >= arg)) return false
    }
    return true
}
function deadline(state, id) {
    const value = readDraftField(state, 'crisisSurprise')?.open?.[id]
    return positive(value) ? value : 0
}
export function requireCrisisOpening(c, config) {
    if (!policy.enabled || !policy.requireOpen || config.dungeon.openType !== 5) return
    const end = deadline(c.state, config.dungeon.id)
    ensure(end, 'Limited crisis is not open', ErrorCode.ChapterNotOpen)
    ensure(end > c.now, 'Limited crisis has expired', ErrorCode.InstanceIdOutTime)
    return end
}
export function recordCrisisTrigger(c, kind, amount = 1, { login = false } = {}) {
    if (!policy.enabled || !positive(amount) || c.state.sharedTeamRun) return
    const { byKind } = surpriseCatalogue(c.tables)
    const now = Math.floor(c.now)
    for (const rule of byKind.get(kind) ?? []) {
        if (!eligible(c.state, rule.rules)) continue
        const prior = readDraftField(c.state, 'crisisSurprise') ?? { version: 1, counts: {}, open: {} }
        const count = prior.counts?.[rule.id] ?? 0
        ensure(
            prior.version === 1 && uint(count) && uint(now + rule.duration),
            'Malformed crisis trigger progress',
            ErrorCode.GameConfig,
        )
        const total = count + amount
        const remaining = total % rule.threshold
        const fresh = []
        if (total >= rule.threshold && rule.chance > 0) {
            const pool = rule.ids.filter((id) => deadline(c.state, id) <= now)
            for (let n = Math.floor(total / rule.threshold); n > 0 && pool.length; n--) {
                if (c.randomInt(0, policy.probabilityScale) >= rule.chance) continue
                const at = pool.length === 1 ? 0 : c.randomInt(0, pool.length)
                fresh.push(pool.splice(at, 1)[0])
            }
        }
        if (remaining === count && !fresh.length) continue
        const open = { ...prior.open },
            counts = { ...prior.counts, [rule.id]: remaining }
        for (const id of fresh) open[id] = now + rule.duration
        c.state.crisisSurprise = { ...prior, counts, open }
        requestStateWrite(c.state, 'crisisSurprise')
        if (!fresh.length) continue
        // 9555 queues the notice. Only 9512 installs the client's countdown.
        for (const id of fresh)
            c.pushBefore('SCProtoOpenMultiCompaignNtf', { dungeon_id: id, enable_end_time: open[id] })
        if (!login)
            c.pushBefore('CSProtoMultiCampaignInfoSync', {
                camp: fresh.map((id) => surpriseRow(c.tables, c.state, id, open[id])),
            })
    }
}
// Project the same history for login, new openings and in-scene refreshes.
// A late settlement from an old run must not shorten a newer window.
export function crisisHistoryRow(state, id, entry, scene, record, runEnd = 0) {
    const saved = readDraftField(state, 'crisisSurprise')?.history?.[id]
    const end = Math.max(deadline(state, id), runEnd ?? 0)
    const result = soloDungeonHistory(id, entry, scene, record, end)
    if (!saved) return result
    if (result?.status === 4) return { ...result, score: Math.max(result.score, saved.score) }
    return {
        dungeon_id: id,
        status: 0,
        star: saved.star,
        score: saved.score,
        clearance_time: '0',
        enable_end_time: end || saved.end,
    }
}
function surpriseRow(tables, state, id, end) {
    const entry = surpriseCatalogue(tables).candidates.get(id)
    const record = state.crisisDungeons?.records?.[entry]
    const boxes = record ? chestsFor(tables, 4, id) : []
    return crisisHistoryRow(state, id, entry, boxes.length === 1 ? boxes[0].worldmapcityid : undefined, record, end)
}
export function withCrisisOpenings(tables, state, camp, now) {
    const saved = readDraftField(state, 'crisisSurprise')
    if (!saved || !policy.enabled) return camp
    const seen = new Map(camp.map((row) => [row.dungeon_id, row]))
    const ids = new Set([...Object.keys(saved.open ?? {}), ...Object.keys(saved.history ?? {})])
    const { candidates } = surpriseCatalogue(tables)
    for (const raw of ids) {
        const id = Number(raw)
        if (!candidates.has(id)) continue
        const history = saved.history?.[id]
        // 0601c302 retains expired deadlines without installing a timer.
        // 0601ae0a needs that timestamp to distinguish expiry from no limit.
        const end = deadline(state, id) || (positive(history?.end) && history.end <= now ? history.end : 0)
        if (!end && !history) continue
        const existing = seen.get(id)
        if (existing) {
            if (end) existing.enable_end_time = end
            if (history) existing.score = Math.max(existing.score, history.score)
        } else camp.push(surpriseRow(tables, state, id, end))
    }
    return camp
}
