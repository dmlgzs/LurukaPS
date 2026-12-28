import { ErrorCode } from './error-codes.js'
import fs from 'node:fs'
import { ensure } from './handlers/common.js'
import { assistantLevel } from './growup-cycle.js'
import { parseFinishCondition } from './finish-condition-parser.js'
const policy = JSON.parse(fs.readFileSync(new URL('../configs/growup-score-policy.json', import.meta.url)))
export const growupScoreVersion = policy.version
const rankCaches = new WeakMap()
const rewardTargets = new WeakMap()

// 10400 reports the last result until each score target is reached. The
// ending book and claim checks still use the best score, independently.
export function recordGrowupRewardScores(tables, entry, systemId, score) {
    let targets = rewardTargets.get(tables)
    if (!targets) {
        targets = new Map()
        for (const row of tables.get('game_events_reward')) {
            const ast = parseFinishCondition(row.finishCondition)
            if (ast?.type !== 'leaf' || ast.tokens[0] !== 80006 || ast.tokens.length !== 3) continue
            const [, system, threshold] = ast.tokens
            if (threshold !== row.para || threshold <= 0) continue
            if (!targets.has(system)) targets.set(system, new Set())
            targets.get(system).add(threshold)
        }
        rewardTargets.set(tables, targets)
    }
    if (!targets.has(systemId)) return
    const values = {}
    // Existing saves cannot establish the first qualifying result. Keep the
    // previously displayed best for completed goals when recording a new run.
    const best = Math.max(0, ...entry.growup.end_data.complete_end.map((ending) => Number(ending.top_rating ?? 0)))
    for (const target of targets.get(systemId)) {
        const previous = entry.growupRewardScores?.[target]
        values[target] = best >= target ? (previous >= target && previous <= best ? previous : best) : score
    }
    entry.growupRewardScores = values
}

export function growupRewardDisplay(entry, result) {
    const value = result.wireValue ?? 0
    const ast = result.program.ast
    if (ast?.type !== 'leaf' || result.complete === null) return value
    const [kind, , target] = ast.tokens
    if (kind === 80006) {
        const score = entry.growupRewardScores?.[target]
        if (Number.isSafeInteger(score) && score >= 0 && score <= value && score >= target === result.complete)
            return score
    }
    if ([80003, 80013, 80014, 80015].includes(kind)) return Math.min(value, result.program.target)
    return value
}
function attributeScore(tables, id, attrs, version) {
    if (version === 1) {
        ensure(
            policy.legacy?.[1]?.attributeMultiplier === 2,
            'Legacy cultivation score policy is malformed',
            ErrorCode.GameConfig,
        )
        return attrs.reduce((sum, x) => sum + x.attr_value, 0) * policy.legacy[1].attributeMultiplier
    }
    ensure(version === growupScoreVersion, 'Cultivation score model is not implemented', ErrorCode.FunctionClosed)
    ensure(
        policy.local === true &&
            policy.officialBackendVerified === false &&
            policy.attributeModel === 'table-point-bands' &&
            policy.attributePointStart === 1 &&
            policy.attributeRounding === 'sum-half-up' &&
            policy.history === 'preserve-finalized',
        'Invalid LOCAL cultivation score policy',
        ErrorCode.GameConfig,
    )
    let cache = rankCaches.get(tables)
    if (!cache) rankCaches.set(tables, (cache = new Map()))
    let ranks = cache.get(id)
    if (!ranks) {
        ranks = tables
            .get('game_events_cul_attrRate')
            .filter((r) => r.eventid === id)
            .sort((a, b) => a.needAttr - b.needAttr)
        ensure(
            ranks[0]?.needAttr === 0 &&
                ranks.every(
                    (r, i) =>
                        Number.isSafeInteger(r.needAttr) &&
                        r.needAttr >= 0 &&
                        Number.isSafeInteger(r.finalscore) &&
                        r.finalscore >= 0 &&
                        (!i || r.needAttr > ranks[i - 1].needAttr),
                ),
            'Cultivation attribute score bands are unavailable or malformed',
            ErrorCode.GameConfig,
        )
        cache.set(id, ranks)
    }
    let units = 0n
    for (const attr of attrs)
        for (let i = 0; i < ranks.length; i++) {
            const row = ranks[i],
                first = Math.max(1, row.needAttr),
                last = Math.min(attr.attr_value, ranks[i + 1] ? ranks[i + 1].needAttr - 1 : attr.attr_value)
            if (last >= first) units += BigInt(last - first + 1) * BigInt(row.finalscore)
        }
    const rounded = (units + 5000n) / 10000n
    ensure(rounded <= BigInt(Number.MAX_SAFE_INTEGER), 'Cultivation attribute score overflow', ErrorCode.GameConfig)
    return Number(rounded)
}
export function cultivationScore(system, id, { attrs, chrs, trails }, version = growupScoreVersion) {
    const expected = system.tables
        .get('game_events_cul_attr')
        .filter((x) => x.systemId === id)
        .map((x) => x.AttrId)
    ensure(
        attrs?.length === expected.length &&
            new Set(attrs.map((x) => x.attr_id)).size === expected.length &&
            attrs.every((x) => expected.includes(x.attr_id) && Number.isSafeInteger(x.attr_value) && x.attr_value >= 0),
        'Incomplete cultivation score attributes',
        ErrorCode.GameConfig,
    )
    const attributes = attributeScore(system.tables, id, attrs, version)
    ensure(
        Array.isArray(chrs) &&
            new Set(chrs.map((x) => x.assist_char_id)).size === chrs.length &&
            chrs.every((x) => Number.isSafeInteger(x.bond) && x.bond >= 0),
        'Invalid cultivation score assistants',
        ErrorCode.GameConfig,
    )
    const assistants = chrs.reduce((sum, x) => sum + assistantLevel(system, x).finalscore, 0)
    ensure(trails?.length === 3, 'Incomplete cultivation score examinations', ErrorCode.GameConfig)
    const phases = new Set()
    const examinations = trails.reduce((sum, result) => {
        const trial = system.tables
            .get('game_events_cul_trial')
            .find((x) => x.systemId === id && x.trialId === result.trail_id)
        ensure(
            trial &&
                [1, 2, 3].includes(trial.phase) &&
                !phases.has(trial.phase) &&
                Number.isInteger(result.star) &&
                result.star >= 1 &&
                result.star <= 3,
            'Invalid cultivation score examination',
            ErrorCode.GameConfig,
        )
        phases.add(trial.phase)
        const bonus = Number(String(trial.finalscore).split('|')[result.star - 1])
        ensure(Number.isSafeInteger(bonus) && bonus >= 0, 'Missing cultivation score star bonus', ErrorCode.GameConfig)
        return sum + bonus
    }, 0)
    const total = attributes + assistants + examinations
    ensure(Number.isSafeInteger(total) && total >= 0, 'Invalid cultivation final score', ErrorCode.GameConfig)
    return { version, attributes, assistants, examinations, total }
}
