import { ErrorCode } from './error-codes.js'
import { importCultSlots } from './cult-archive-import.js'
import { ensure } from './handlers/common.js'
import { improvesSoloTime, validInstanceUint64 } from './solo-dungeon-history.js'

export function freshCultArchive() {
    return {
        version: 1,
        archive: [],
        history_trail_stage: 0,
        endless_max_score: '0',
        endless_max_wave: 0,
        rank_permyriad_max: 0,
        trails: [],
    }
}

export function cultTrialStarMask(goals, score) {
    const thresholds = String(goals).split('|').map(Number)
    ensure(
        thresholds.length <= 31 && thresholds.every((x) => Number.isSafeInteger(x) && x >= 0),
        'Invalid cultivation score goals',
        ErrorCode.GameConfig,
    )
    return thresholds.reduce((mask, goal, index) => mask + (score >= goal ? 2 ** index : 0), 0)
}

export function cultStarCount(mask) {
    let count = 0
    for (; mask; mask &= mask - 1) count++
    return count
}

// 9001 is keyed by dungeon, not by trial. It is display data only and
// must never substitute for the 9616 sweep prerequisite.
export function importCultInstances(catalog, entries, instances) {
    for (const trial of catalog.tables.get('game_events_cul_trial')) {
        const record = instances[trial.dungeonId]
        if (!record || record.ins_id !== trial.dungeonId || ![1, 2, 3].includes(trial.phase)) continue
        const activity = catalog.rows.find((row) => row.type === 60 && row.systemId === trial.systemId)
        const entry = activity && entries?.[activity.id]
        if (
            !entry ||
            !validInstanceUint64(record.score) ||
            !validInstanceUint64(record.success_time) ||
            !record.ins_star ||
            record.ins_star !== cultTrialStarMask(trial.goal, BigInt(record.score))
        )
            continue
        const { ins_id, ins_star, success_time, score } = record
        const records = (entry.cultInstances ??= {})
        records[ins_id] = { ins_id, ins_star, success_time, score }
    }
}

export function recordCultInstance(entry, run) {
    if (run.status !== 3 || !run.star_mask || !Number.isSafeInteger(run.elapsed_seconds) || run.elapsed_seconds < 0)
        return
    const old = entry.cultInstances?.[run.dungeon_id]
    if (!improvesSoloTime(run.star, run.elapsed_seconds, old && cultStarCount(old.ins_star), Number(old?.success_time)))
        return
    const instance = {
        ins_id: run.dungeon_id,
        ins_star: run.star_mask,
        score: String(run.score),
        success_time: String(run.elapsed_seconds),
    }
    entry.cultInstances = { ...entry.cultInstances, [run.dungeon_id]: instance }
}

export function appendCultInstances(catalog, state, snapshot) {
    for (const row of catalog.rows) {
        if (row.type !== 60) continue
        const records = state.activities?.[row.id]?.cultInstances
        if (records) snapshot.infos.push(...Object.values(records))
    }
    return snapshot
}

// 9616 replaces one activity at a time, then applies deletions. Ordinary
// trial records and numbered slots are independent of a live run.
export function importCultTrialHistory(catalog, entries, syncs, skipped, owner, at) {
    const saves = new Map()
    for (const sync of syncs) {
        for (const save of sync.data ?? []) saves.set(save.activity_id, save)
        for (const id of sync.del_activitys ?? []) saves.delete(id)
    }
    if (!saves.size) return
    const trials = new Map(catalog.tables.get('game_events_cul_trial').map((row) => [row.trialId, row]))
    for (const row of catalog.rows) {
        const save = saves.get(row.id),
            entry = entries[row.id]
        if (row.type !== 60 || !entry || (!save?.trails?.length && !save?.archive?.length)) continue
        const history = freshCultArchive()
        const results = new Map((save.trails ?? []).map((result) => [result.trail_id, result]))
        for (const [id, result] of results) {
            const trial = trials.get(id),
                { star, score, rate = 0, guid = '' } = result
            if (
                !trial ||
                trial.systemId !== row.systemId ||
                ![1, 2, 3].includes(trial.phase) ||
                ![1, 2, 3].includes(star) ||
                !validInstanceUint64(score) ||
                star !== cultStarCount(cultTrialStarMask(trial.goal, BigInt(score))) ||
                !Number.isInteger(rate) ||
                rate < 0 ||
                rate > 0xffffffff ||
                typeof guid !== 'string'
            ) {
                skipped.push(`养成活动 ${row.id} 的试炼 ${id}（无法核对普通试炼成绩）`)
                continue
            }
            history.trails.push({ trail_id: id, star, score, rate, guid })
        }
        if (save.archive?.length) importCultSlots(catalog.growup, row, entry, history, save.archive, owner, at, skipped)
        if (!history.trails.length && !history.archive.length) continue
        if ([1, 2, 3, 4].includes(save.history_trail_stage)) history.history_trail_stage = save.history_trail_stage
        entry.growupArchive = history
    }
}

// Only an actual battle can advance the ledger after import.
export function recordCultTrialHistory(entry, trial, result) {
    if (![1, 2, 3].includes(trial.phase) || result.star < 1) return false
    // Replacement below never mutates an existing result or archive slot.
    const ledger = (entry.growupArchive = entry.growupArchive ? { ...entry.growupArchive } : freshCultArchive())
    ensure(
        ledger.version === 1 && Array.isArray(ledger.trails),
        'Invalid cultivation history ledger',
        ErrorCode.GameConfig,
    )
    const old = ledger.trails.find((x) => x.trail_id === result.trail_id)
    if (!old || result.star > old.star || (result.star === old.star && BigInt(result.score) > BigInt(old.score)))
        ledger.trails = [...ledger.trails.filter((x) => x.trail_id !== result.trail_id), structuredClone(result)]
    ledger.history_trail_stage = Math.max(ledger.history_trail_stage ?? 0, trial.phase)
    return true
}
