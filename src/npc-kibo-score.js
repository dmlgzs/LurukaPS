import policy from '../configs/npc-arena-score-policy.json' with { type: 'json' }
import { arenaContext, arenaSimulationMillis, secondsToArenaMs } from './npc-kibo-time.js'
import { arenaScoreOutcome, sealArenaScoreOutcome } from './npc-kibo-outcome-time.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const rateCache = new WeakMap()
const uint = (value) => Number.isSafeInteger(value) && value >= 0

function rates(tables) {
    if (!rateCache.has(tables)) {
        const value = tables.get('game').find((row) => row.title === policy.rateParameter)?.value
        const rows = String(value ?? '')
            .split('|')
            .filter(Boolean)
            .map((text) => {
                const parts = text.split('#').map(Number)
                ensure(parts.length === 2 && parts.every(uint), 'Invalid arena score rate', ErrorCode.GameConfig)
                const [at, rate] = parts
                return { at, startMs: (at === 0 ? 0 : at + 1) * 1000, rate }
            })
        ensure(
            policy.model === 'E1' &&
                uint(policy.tickMs) &&
                policy.tickMs > 0 &&
                uint(policy.emptyGraceMs) &&
                uint(policy.deltaQuantumMs) &&
                policy.deltaQuantumMs > 0 &&
                rows.length > 0 &&
                rows[0].at === 0 &&
                rows.every((row, i) => !i || row.at > rows[i - 1].at),
            'Arena E1 score configuration unavailable',
            ErrorCode.GameConfig,
        )
        rateCache.set(tables, rows)
    }
    return rateCache.get(tables)
}

function emptyCamp(run) {
    let self = false,
        enemy = false
    for (const uuid of Object.keys(run.in_fight)) {
        if (run.actors[uuid].camp === 1) self = true
        else enemy = true
    }
    return self === enemy ? 0 : self ? 2 : 1
}

export function arenaScoreClockStart(now) {
    return {
        score_model: policy.model,
        score_at: now,
        score_next_at: (secondsToArenaMs(now) + policy.tickMs) / 1000,
        score_empty_camp: 0,
        score_empty_since: undefined,
    }
}

// Called after accepted membership changes, including while a guide freezes
// simulation. No polling delay is added to the new empty interval's grace.
export function markArenaScoreMembership(c) {
    const battle = c.state.combat,
        run = battle?.npcDuel
    if (!run || run.score_model !== policy.model) return
    const camp = emptyCamp(run)
    if (camp !== run.score_empty_camp)
        battle.npcDuel = {
            ...run,
            score_empty_camp: camp,
            score_empty_since: camp ? arenaSimulationMillis(c) / 1000 : undefined,
        }
}

export function advanceArenaScores(c) {
    c = arenaContext(c)
    const battle = c.state.combat
    let run = battle?.npcDuel
    if (
        !run ||
        run.pause ||
        run.summon_perform?.paused ||
        run.regular_started_at === undefined ||
        run.result ||
        arenaScoreOutcome(run)
    )
        return false
    const schedule = rates(c.tables),
        now = Math.min(arenaSimulationMillis(c), secondsToArenaMs(run.end_at))
    if (run.score_model !== policy.model) {
        battle.npcDuel = {
            ...run,
            score_legacy: {
                model: run.score_model ?? 'continuous',
                at: run.score_at,
                ...(run.score_remainders ? { remainders: { ...run.score_remainders } } : {}),
            },
            ...arenaScoreClockStart(now / 1000),
            score_remainders: undefined,
        }
        markArenaScoreMembership(c)
        return false
    }
    markArenaScoreMembership(c)
    run = battle.npcDuel
    const from = secondsToArenaMs(run.score_at),
        nextDue = secondsToArenaMs(run.score_next_at),
        started = secondsToArenaMs(run.regular_started_at),
        empty = run.score_empty_camp
    ensure(
        [from, nextDue, now, started].every(uint) &&
            from >= started &&
            nextDue >= from &&
            [0, 1, 2].includes(empty) &&
            [1, 2].every((camp) => uint(run.scores[camp])) &&
            (!empty || uint(secondsToArenaMs(run.score_empty_since))),
        'Invalid saved arena E1 score clock',
        ErrorCode.GameConfig,
    )
    if (now < nextDue || now <= from) return false
    const nextAt = nextDue + (Math.floor((now - nextDue) / policy.tickMs) + 1) * policy.tickMs
    const ready = empty && now - secondsToArenaMs(run.score_empty_since) >= policy.emptyGraceMs
    // If no tick ran during grace, discard its nominal tick intervals rather
    // than charging the entire grace on the first delayed execution.
    const eligibleFrom = ready
        ? Math.max(
              from,
              nextDue +
                  (Math.ceil(
                      (secondsToArenaMs(run.score_empty_since) + policy.emptyGraceMs - nextDue) / policy.tickMs,
                  ) -
                      1) *
                      policy.tickMs,
          )
        : from
    let loss = 0,
        quantified = false
    if (ready)
        for (let i = 0; i < schedule.length; i++) {
            const left = Math.max(eligibleFrom, started + schedule[i].startMs),
                right = Math.min(now, started + (schedule[i + 1]?.startMs ?? Infinity)),
                elapsed = Math.max(0, right - left),
                quantized = Math.floor(elapsed / policy.deltaQuantumMs) * policy.deltaQuantumMs
            if (quantized > 0) quantified = true
            loss += Math.floor((quantized * schedule[i].rate) / 1000)
        }
    const scores = loss ? { ...run.scores, [empty]: Math.max(0, run.scores[empty] - loss) } : run.scores
    let next = {
        ...run,
        scores,
        score_next_at: nextAt / 1000,
        // Keep a subquantum delta until it can be settled. During grace or
        // nonempty intervals, consume time without accumulating hidden loss.
        score_at: ready && !quantified ? run.score_at : now / 1000,
    }
    if (loss) next = sealArenaScoreOutcome(next, now, scores, 'passive')
    battle.npcDuel = next
    if (loss)
        c.push('SCProtoKiboDuelArenaScoreInfoSync', {
            score_infos: [1, 2].map((camp) => ({ camp, score: scores[camp] })),
        })
    return loss > 0
}
