import { cultArchiveTotal, recordCultRankResult } from './cult-rank-progress.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { archiveSlotLimit } from './cult-archive-data.js'
import { effectiveGrowupSkills } from './growup-skills.js'
import trialPolicy from '../configs/trial-equipment-policy.json' with { type: 'json' }
import { heroGradeRows } from './hero-grade.js'

// Each fight owns a deep copy. Saving/resetting a normal run, or overwriting a
// numbered archive while fighting, must not change actors or the score rate.
export function selectCultArchive(c, row, entry, request, trial, activeRun) {
    ensure(
        Number.isInteger(request.archive_id) &&
            request.archive_id >= 1 &&
            request.archive_id <= archiveSlotLimit(c.activityCatalog.growup.config(row.systemId)),
        'Invalid cultivation archive slot',
        ErrorCode.ActivityArchiveParamError,
    )
    ensure(trial.phase === 4, 'A saved archive requires the endless trial', ErrorCode.ActivityGrowUpInvalidStage)
    const saved = activeRun
        ? activeRun.archive
        : entry.growupArchive?.archive?.find((x) => x.archive_id === request.archive_id)
    if (activeRun)
        ensure(
            saved?.archive_id === request.archive_id,
            'Active trial archive snapshot is missing or inconsistent',
            ErrorCode.GameConfig,
        )
    ensure(saved, 'Cultivation archive does not exist', ErrorCode.ActivityArchiveParamError)
    const config = c.activityCatalog.growup.config(row.systemId),
        attrs = c.activityCatalog.tables.get('game_events_cul_attr').filter((x) => x.systemId === row.systemId)
    ensure(
        /^\d+$/.test(String(saved.guid)) &&
            BigInt(saved.guid) > 0n &&
            BigInt(saved.guid) >> 32n === BigInt(c.id) &&
            Array.isArray(saved.growup_train_attr) &&
            saved.growup_train_attr.length === attrs.length &&
            new Set(saved.growup_train_attr.map((x) => x.attr_id)).size === attrs.length &&
            saved.growup_train_attr.every(
                (x) =>
                    attrs.some((a) => a.AttrId === x.attr_id) &&
                    Number.isSafeInteger(x.attr_value) &&
                    x.attr_value >= 0 &&
                    x.attr_value <= config.maxAttr,
            ),
        'Cultivation archive identity or attributes are damaged',
        ErrorCode.GameConfig,
    )
    ensure(
        c.activityCatalog.tables
            .get('game_events_cul_starting')
            .some((x) => x.systemId === row.systemId && x.startingId === saved.starting_id),
        'Saved cultivation starting configuration unavailable',
        ErrorCode.ActivityInvalidGrowUpConf,
    )
    return saved
}

// The buff is the alternative when a grade cannot be added. Resolve the
// target from the actual interim row, never from the owned hero or slot order.
export function cultTrialGrade(config, nodes, templates) {
    const node = nodes.find((n) => n.buffid && trialPolicy.cultivationGradeEffects[n.buffid] === config.defaulthero)
    if (!node) return
    const target = templates.find((t) => t?.heroId === config.defaulthero)
    if (!target) return
    const grade = target.gradeLevel + 1
    if (!heroGradeRows(target.heroId).some((row) => row.grade === grade)) return
    return { template: target.id, grade, buff: node.buffid }
}

export function cultArchiveLoadout(catalog, run, config, liveGrowup) {
    const source = run.archive_id ? run.archive : liveGrowup
    if (!source) return config
    const systemId = catalog.rows.find((x) => x.id === run.activity_id).systemId,
        nodes = effectiveGrowupSkills(catalog.growup, source, systemId).nodes
    // The client's formation UI evaluates 80009 against archived attributes
    // (060170b3 -> 0600501b -> 0600501d), independent of the live normal run.
    // These current template rows are one attribute's increasing tiers. Do not
    // choose by final score, or silently decide a future conflicting branch.
    const applicable = nodes.filter((node) => node.herointerimid).sort((a, b) => a.pos - b.pos)
    ensure(
        new Set(applicable.map((x) => x.attribute)).size <= 1,
        'Conflicting cultivation archive loadout branches',
        ErrorCode.FunctionClosed,
    )
    const selected = applicable.at(-1)
    const loadout = selected
        ? { ...config, herointerimid: selected.herointerimid, petinterimid: selected.petinterimid }
        : config
    const trialGrade = cultTrialGrade(
        config,
        nodes,
        String(loadout.herointerimid)
            .split('|')
            .map((id) => catalog.tables.find('hero_interim', Number(id))),
    )
    return trialGrade ? { ...loadout, trialGrade } : loadout
}

export function recordCultArchiveResult(tables, state, now) {
    const live = state.cultTrial
    if (
        !live?.archive_id ||
        !live.battle_complete ||
        live.result_published ||
        !live.real_start_time ||
        !live.current_wave
    )
        return false
    const run = (state.cultTrial = { ...live, battle_score: live.score ?? 0, score: cultArchiveTotal(live) })
    state.activities = { ...state.activities }
    // Combat borrows unrelated cards. Own just this activity for the
    // archive write and its subsequent reward projection.
    const entry = (state.activities[run.activity_id] = structuredClone(state.activities[run.activity_id])),
        ledger = entry.growupArchive
    ensure(ledger?.version === 1, 'Cultivation archive ledger unavailable', ErrorCode.GameConfig)
    // The frozen entry snapshot owns the raising score, even if its
    // numbered slot has since been replaced.
    const result = {
        trail_id: run.trial_id,
        star: 0,
        score: String(run.score ?? 0),
        rate: run.score_rate ?? 10000,
        guid: run.archive.guid,
    }
    const previous = ledger.trails.find((x) => x.trail_id === run.trial_id)
    if (!previous || BigInt(result.score) > BigInt(previous.score))
        ledger.trails = [...ledger.trails.filter((x) => x.trail_id !== run.trial_id), result]
    ledger.endless_max_score = String(
        BigInt(ledger.endless_max_score ?? '0') > BigInt(result.score) ? ledger.endless_max_score : result.score,
    )
    ledger.endless_max_wave = Math.max(ledger.endless_max_wave ?? 0, run.completed_waves ?? 0)
    recordCultRankResult(tables, state, run, now)
    run.result_published = true
    return true
}
