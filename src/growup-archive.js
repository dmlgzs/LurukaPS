import { ErrorCode } from './error-codes.js'
import { sameData } from './plain-data.js'
import { ensure } from './handlers/common.js'
import { cultivationScore } from './growup-score.js'
import { freshCultArchive } from './cult-trial-history.js'
import { growupEndingMatchesTrial } from './growup-ending.js'
import { archiveSlotLimit, skillSnapshot, requireArchiveRating } from './cult-archive-data.js'
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function archiveLedger(entry, limit) {
    const ledger = (entry.growupArchive ??= freshCultArchive())
    ensure(
        ledger.version === 1 &&
            Array.isArray(ledger.archive) &&
            ledger.archive.length <= limit &&
            new Set(ledger.archive.map((x) => x.archive_id)).size === ledger.archive.length &&
            ledger.archive.every((x) => uint(x.archive_id) && x.archive_id >= 1 && x.archive_id <= limit),
        'Invalid saved cultivation archives',
        ErrorCode.GameConfig,
    )
    return ledger
}
function wireActivity(id, ledger, selected) {
    // ShowSuccessUI subtracts the cached slot score from 9505. The
    // selected slot must match the same frozen build as the active fight.
    const slots = selected
        ? [...ledger.archive.filter((s) => s.archive_id !== selected.archive_id), selected]
        : ledger.archive
    return {
        activity_id: id,
        history_trail_stage: ledger.history_trail_stage ?? 0,
        archive: structuredClone(slots).sort((a, b) => a.archive_id - b.archive_id),
        endless_max_score: String(ledger.endless_max_score ?? 0),
        endless_max_wave: ledger.endless_max_wave ?? 0,
        rank_permyriad_max: ledger.rank_permyriad_max ?? 0,
        trails: structuredClone(ledger.trails ?? []),
    }
}
export function growupArchiveSnapshot(catalog, state, selection) {
    const data = []
    for (const row of catalog.rows) {
        if (row.type !== 60 || (selection && !selection.includes(row.id))) continue
        const entry = state.activities?.[row.id]
        if (!entry?.growupArchive) continue
        const run = state.cultTrial
        const selected =
            run?.archive_id && run.activity_id === row.id && run.map_id === state.world?.map_id
                ? run.archive
                : undefined
        data.push(
            wireActivity(row.id, archiveLedger(entry, archiveSlotLimit(catalog.growup.config(row.systemId))), selected),
        )
    }
    return { data, del_activitys: [] }
}
// Restore the real slot on exit only if the in-fight projection hid an
// overwrite or removal. Never write the frozen build back to the ledger.
export function restoreCultArchiveDisplay(state, run, push) {
    if (!run.archive_id || !run.archive) return
    const ledger = state.activities?.[run.activity_id]?.growupArchive
    const current = ledger?.archive.find((s) => s.archive_id === run.archive_id)
    if (sameData(current, run.archive)) return
    push(
        'CSProtoSyncArchiveGrowupData',
        ledger
            ? { data: [wireActivity(run.activity_id, ledger)], del_activitys: [] }
            : { data: [], del_activitys: [run.activity_id] },
    )
}
// LOCAL: if the run ends without a final live 9617, a fresh start must
// still see any actual bests from this run. Sweeps never write such a best.
export function syncCultHistoryOnReset(c, catalog, row, entry, g) {
    if (!g.cur_starting_id || (g.cur_stage === 4 && g.trails.at(-1)?.rate > 0)) return
    if (entry.growupArchive?.trails?.some((result) => result.guid === g.guid))
        c.pushBefore('CSProtoSyncArchiveGrowupData', growupArchiveSnapshot(catalog, c.state, [row.id]))
}
export function archiveGrowupData(c, r, catalog) {
    const { row, entry } = catalog.require(c.state, c.now, r.activity_id, [60])
    const limit = archiveSlotLimit(catalog.growup.config(row.systemId))
    ensure(
        Number.isSafeInteger(r.archive_id) && r.archive_id >= 1 && r.archive_id <= limit,
        'Invalid cultivation archive slot',
        ErrorCode.ActivityArchiveParamError,
    )
    ensure(
        !row.guideTaskId || catalog.taskDone(c.state, row.guideTaskId),
        'Complete cultivation guide first',
        ErrorCode.ActivityGrowUpCondLimit,
    )
    const system = catalog.growup,
        g = system.ensure(entry, row.systemId),
        config = system.config(row.systemId)
    ensure(
        g.cur_starting_id > 0 && g.cur_stage === 4 && g.cur_growup_trail_stage === 4,
        'Cultivation result is not complete',
        ErrorCode.ActivityGrowUpInvalidStage,
    )
    ensure(
        r.starting_id === g.cur_starting_id,
        'Cultivation archive starting selection differs',
        ErrorCode.ActivityStartingNotEqual,
    )
    const finals = g.trails.filter((result) =>
        system.tables
            .get('game_events_cul_trial')
            .some((trial) => trial.systemId === row.systemId && trial.trialId === result.trail_id && trial.phase === 3),
    )
    ensure(
        finals.length === 1 && g.trails.length === 3,
        'Cultivation examinations are incomplete',
        ErrorCode.CultEndNotComplete,
    )
    const trial = system.tables
            .get('game_events_cul_trial')
            .find((x) => x.systemId === row.systemId && x.trialId === finals[0].trail_id),
        ending = system.tables
            .get('game_events_cul_end')
            .find(
                (x) =>
                    x.systemId === row.systemId &&
                    x.endingId === trial.ending &&
                    growupEndingMatchesTrial(system.tables, x, trial, g.cur_starting_difficult_lv ?? 0),
            )
    ensure(ending, 'Cultivation ending configuration unavailable', ErrorCode.CultInvalidEndId)
    ensure(
        g.trails.every((result) =>
            system.tables
                .get('game_events_cul_trial')
                .some(
                    (candidate) =>
                        candidate.systemId === row.systemId &&
                        candidate.trialId === result.trail_id &&
                        candidate.difficult === (g.cur_starting_difficult_lv ?? 0),
                ),
        ),
        'Cultivation examinations mix difficulties',
        ErrorCode.CultEndNotComplete,
    )
    ensure(
        /^\d+$/.test(String(g.guid)) && BigInt(g.guid) > 0n && BigInt(g.guid) >> 32n === BigInt(c.id),
        'Invalid cultivation run identity',
        ErrorCode.GameConfig,
    )
    ensure(
        g.trails.every(
            (result) =>
                c.state.acceptedCultTrials?.[g.guid + ':' + result.trail_id] &&
                (!result.guid || result.guid === String(g.guid)),
        ) &&
            g.end_data.complete_end.some(
                (x) => x.id === ending.endingId && x.starting_ids?.includes(g.cur_starting_id),
            ),
        'Cultivation completion receipt is missing',
        ErrorCode.CultEndNotComplete,
    )
    ensure(
        g.growup_train_attr.every((x) => uint(x.attr_value) && x.attr_value <= config.maxAttr && uint(x.cur_node ?? 0)),
        'Invalid completed cultivation attribute',
        ErrorCode.GameConfig,
    )
    const score = cultivationScore(
        system,
        row.systemId,
        {
            attrs: g.growup_train_attr,
            chrs: g.assist_chars,
            trails: g.trails,
        },
        entry.growupRuntime?.finalScoreVersion ?? 1,
    )
    ensure(
        /^\d+$/.test(String(g.final_score)) && BigInt(g.final_score) === BigInt(score.total),
        'Completed cultivation score is inconsistent',
        ErrorCode.GameConfig,
    )
    requireArchiveRating(system, row.systemId, g.final_score)
    const ledger = archiveLedger(entry, limit),
        old = ledger.archive.find((x) => x.archive_id === r.archive_id)
    if (!old || old.guid !== String(g.guid)) {
        const saved = {
            archive_id: r.archive_id,
            skill_tree_data: skillSnapshot(system.tables, row.systemId, g),
            growup_train_attr: structuredClone(g.growup_train_attr),
            final_score: String(g.final_score),
            starting_id: g.cur_starting_id,
            archive_time: String(c.now),
            assist_chars: structuredClone(g.assist_chars),
            ending_id: ending.endingId,
            guid: String(g.guid),
        }
        ledger.archive = ledger.archive.filter((x) => x.archive_id !== r.archive_id)
        ledger.archive.push(saved)
    }
    // Populate the client's slots before linking this result to its save.
    c.pushBefore('CSProtoSyncArchiveGrowupData', growupArchiveSnapshot(catalog, c.state, [row.id]))
    catalog.notifyOne(c, row, false, { skipEconomy: true })
    return {}
}
