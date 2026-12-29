import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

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

export function cultTrialStarCount(goals, score) {
    return String(goals)
        .split('|')
        .map(Number)
        .filter((goal) => score >= goal).length
}

// 9616 replaces one activity at a time, then applies deletions. Only import
// ordinary trial results. Archive slots and the current run have separate state.
export function importCultTrialHistory(catalog, entries, syncs, skipped) {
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
        if (row.type !== 60 || !entry || !save?.trails?.length) continue
        const history = freshCultArchive()
        const results = new Map(save.trails.map((result) => [result.trail_id, result]))
        for (const [id, result] of results) {
            const trial = trials.get(id),
                { star, score, rate = 0, guid = '' } = result
            if (
                !trial ||
                trial.systemId !== row.systemId ||
                ![1, 2, 3].includes(trial.phase) ||
                ![1, 2, 3].includes(star) ||
                !/^[0-9]{1,20}$/.test(score) ||
                BigInt(score) > 0xffffffffffffffffn ||
                star !== cultTrialStarCount(trial.goal, BigInt(score)) ||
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
        if (!history.trails.length) continue
        if ([1, 2, 3, 4].includes(save.history_trail_stage)) history.history_trail_stage = save.history_trail_stage
        entry.growupArchive = history
    }
}

// Only an actual battle can advance the ledger after import.
export function recordCultTrialHistory(entry, trial, result) {
    if (![1, 2, 3].includes(trial.phase) || result.star < 1) return false
    const ledger = (entry.growupArchive = entry.growupArchive
        ? structuredClone(entry.growupArchive)
        : freshCultArchive())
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
