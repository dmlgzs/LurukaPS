import policy from '../configs/crisis-surprise-policy.json' with { type: 'json' }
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
        if (row.difftype !== 2 || tables.find('dungeon', row.dungeonId)?.openType !== 5) continue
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
    const model = { byKind, candidates }
    models.set(tables, model)
    return model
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
        c.state.crisisSurprise = { version: 1, counts, open }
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
function surpriseRow(tables, state, id, end) {
    const entry = surpriseCatalogue(tables).candidates.get(id)
    const record = state.crisisDungeons?.records?.[entry]
    const boxes = record ? chestsFor(tables, 4, id) : []
    return soloDungeonHistory(id, entry, boxes.length === 1 ? boxes[0].worldmapcityid : undefined, record, end)
}
export function withCrisisOpenings(tables, state, camp, now) {
    const open = readDraftField(state, 'crisisSurprise')?.open
    if (!open || !policy.enabled) return camp
    const seen = new Map(camp.map((row) => [row.dungeon_id, row]))
    for (const [raw, end] of Object.entries(open)) {
        const id = Number(raw)
        if (!positive(end) || end <= now || !surpriseCatalogue(tables).candidates.has(id)) continue
        const existing = seen.get(id)
        if (existing) existing.enable_end_time = end
        else camp.push(surpriseRow(tables, state, id, end))
    }
    return camp
}
