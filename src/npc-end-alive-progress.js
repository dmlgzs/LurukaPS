import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/npc-end-alive-policy.json' with { type: 'json' }
import { naturalNpcConditionSettlement } from './npc-duel-condition-progress.js'
import { arenaOutcomeTime } from './npc-kibo-outcome-time.js'
import { arenaProperty } from './npc-kibo-properties.js'
import { secondsToArenaMs } from './npc-kibo-time.js'
import { NPC_ORIGINAL_COST_SOURCE } from './npc-duel-original-cost.js'
import { noviceNpcDeploymentFacts, noviceNpcFactQualifies } from './novice-duel-events.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    maximum = 0xffffffffffffffffn,
    warned = new Set()
const guid = (value) => typeof value === 'string' && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= maximum
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[npc-end-alive] ' + JSON.stringify({ reason, action: 'settle-normally-skip-unproven-end-fact' }))
    } catch {}
}
const enabled = () =>
    policy.version === 1 &&
    policy.enabled === true &&
    policy.origin === 'LOCAL' &&
    policy.officiallyVerified === false &&
    policy.condition === 15063 &&
    policy.backfill === false &&
    policy.scope === 'existing-natural-npc-pve-settlement' &&
    policy.roster === 'admitted-entry-slots-including-undeployed' &&
    policy.alive === 'accepted-battle-entity-hp-positive-before-result-and-rewards' &&
    policy.selectors === 'exact-alive-count-and-result' &&
    policy.draw === 'record-raw-result3-without-win-loss-remapping'
const lowHpEnabled = () =>
    enabled() &&
    policy.lowHpWin?.condition === 15069 &&
    policy.lowHpWin.requiredRosterSize === 8 &&
    policy.lowHpWin.maximumRatio === 1000 &&
    policy.lowHpWin.ratioScale === 10000 &&
    policy.lowHpWin.maxHpSource === 'current-final-arena-property5' &&
    policy.lowHpWin.comparison === 'each-living-admitted-pet-at-or-below-threshold'
const firstHoldEnabled = () =>
    enabled() &&
    policy.firstHold?.condition === 15066 &&
    policy.firstHold.source === 'selected-first-runtime-actor-original-active-deployment' &&
    policy.firstHold.continuity === 'first-flag-and-entry-ms-equals-regular-start' &&
    policy.firstHold.results === 'any-natural-result-without-surrender'
const oneCostEnabled = () =>
    enabled() &&
    policy.oneCostRoster?.condition === 15064 &&
    policy.oneCostRoster.requiredRosterSize === 8 &&
    policy.oneCostRoster.originalCost === 1 &&
    policy.oneCostRoster.source === 'entry-original-formation-costs' &&
    policy.oneCostRoster.results === 'any-natural-result-without-surrender'
const fewSummonsEnabled = () =>
    enabled() &&
    policy.fewSummonsWin?.condition === 15068 &&
    policy.fewSummonsWin.maximumInstances === 3 &&
    policy.fewSummonsWin.distinctBy === 'accepted-source-guid' &&
    policy.fewSummonsWin.source === 'timed-real-deployments-before-natural-win'

function fewSummonsFact(c, roster, outcome, timing) {
    if (!fewSummonsEnabled() || c.state.sharedTeamRun) return { known: false }
    if (outcome.result !== 1) return { known: true, matched: false }
    try {
        const run = c.state.combat.npcDuel,
            saved = run.noviceEventFacts?.deployments
        if (!object(saved) || Object.keys(saved).length < 1 || Object.keys(saved).length > 8) {
            diagnose('missing-complete-deployment-history')
            return { known: false }
        }
        const rows = noviceNpcDeploymentFacts(run),
            admitted = new Map(roster.map((row) => [row.uuid, row.sourceGuid])),
            qualified = new Set()
        for (const row of rows) {
            const actor = run.actors[row.uuid]
            if (
                admitted.get(row.uuid) !== row.sourceGuid ||
                actor?.camp !== 1 ||
                actor.source_guid !== row.sourceGuid ||
                actor.config_id !== row.configId ||
                !Number.isSafeInteger(row.acceptedAtMs) ||
                typeof row.terminalAlreadyKnown !== 'boolean'
            ) {
                diagnose('unverifiable-timed-deployment-history')
                return { known: false }
            }
            if (noviceNpcFactQualifies(run, timing, row)) qualified.add(row.sourceGuid)
        }
        if (
            !object(run.ever_summoned) ||
            Object.keys(run.ever_summoned).some((id) => run.actors[id]?.camp === 1 && !saved[id]) ||
            !qualified.has(c.state.kiboDuelFirstGuid)
        ) {
            diagnose('incomplete-own-deployment-history')
            return { known: false }
        }
        const sourceGuids = [...qualified].sort()
        return {
            known: true,
            matched: sourceGuids.length <= policy.fewSummonsWin.maximumInstances,
            count: sourceGuids.length,
            sourceGuids,
        }
    } catch {
        diagnose('invalid-optional-deployment-statistic')
        return { known: false }
    }
}

function oneCostRosterFact(snapshot) {
    if (!oneCostEnabled() || snapshot.cost_source !== NPC_ORIGINAL_COST_SOURCE) return { known: false }
    const costs = snapshot.roster.map((row) => ({ slot: row.slot, originalCost: row.original_cost }))
    if (costs.some((row) => !uint(row.originalCost))) {
        diagnose('unverifiable-entry-original-cost')
        return { known: false }
    }
    return {
        known: true,
        matched:
            costs.length === policy.oneCostRoster.requiredRosterSize &&
            costs.every((row) => row.originalCost === policy.oneCostRoster.originalCost),
        costs,
    }
}

function committedFlag(root, field) {
    if (root[field] === undefined) return false
    if (typeof root[field] === 'boolean') return root[field]
    diagnose('invalid-committed-' + field)
    return null
}
function firstHoldFact(c, facts) {
    if (!firstHoldEnabled() || c.state.sharedTeamRun) return { known: false }
    const selected = c.state.kiboDuelFirstGuid,
        matched = facts.filter((row) => row.sourceGuid === selected),
        run = c.state.combat.npcDuel
    if (!guid(selected) || selected === '0' || matched.length !== 1) {
        diagnose('unverifiable-selected-first')
        return { known: false }
    }
    const actor = matched[0],
        entry = run.in_fight?.[actor.uuid]
    if (!actor.hp || !entry || entry.first === false) return { known: true, matched: false, uuid: actor.uuid }
    if (entry.first !== true || !Number.isFinite(entry.entered_at)) {
        diagnose('unverifiable-original-first-deployment')
        return { known: false }
    }
    const enteredMs = secondsToArenaMs(entry.entered_at),
        startMs = secondsToArenaMs(run.regular_started_at)
    return {
        known: true,
        matched: Number.isSafeInteger(enteredMs) && enteredMs === startMs,
        uuid: actor.uuid,
        sourceGuid: actor.sourceGuid,
        enteredMs,
        startMs,
    }
}
function lowHpWinFact(c, facts, outcome) {
    if (!lowHpEnabled() || c.state.sharedTeamRun) return { known: false }
    if (outcome.result !== 1 || facts.length !== policy.lowHpWin.requiredRosterSize || facts.some((row) => !row.hp))
        return { known: true, matched: false }
    try {
        const roster = facts.map((row) => ({
            uuid: row.uuid,
            hp: row.hp,
            maxHp: arenaProperty(c, row.uuid, 5, undefined, false),
        }))
        if (roster.some((row) => !uint(row.maxHp) || !row.maxHp)) {
            diagnose('unverifiable-current-max-hp')
            return { known: false }
        }
        return {
            known: true,
            matched: roster.every(
                (row) => row.hp * policy.lowHpWin.ratioScale <= row.maxHp * policy.lowHpWin.maximumRatio,
            ),
            roster,
        }
    } catch {
        // Optional percentage statistics must not block the original result,
        // rewards or alive-count facts when their property source is missing.
        diagnose('current-max-hp-source-unavailable')
        return { known: false }
    }
}
function progress(state) {
    const root = state.npcDuelEndProgress
    if (root === undefined) return { version: 1, revision: 0, counts: {} }
    if (
        !object(root) ||
        root.version !== 1 ||
        !Number.isSafeInteger(root.revision) ||
        root.revision < 0 ||
        !object(root.counts) ||
        Object.keys(root.counts).length > 27 ||
        !Object.entries(root.counts).every(
            ([key, value]) =>
                /^[123]:[0-8]$/.test(key) &&
                typeof value === 'string' &&
                /^(0|[1-9]\d{0,19})$/.test(value) &&
                BigInt(value) <= maximum,
        )
    ) {
        diagnose('invalid-committed-end-facts')
        return null
    }
    return root
}
export function npcEndAliveRule(tables, tokens) {
    if (Array.isArray(tokens) && tokens.length === 1 && tokens[0] === 15068)
        return (
            fewSummonsEnabled() &&
            tables.find('common_condition', 15068)?.name === 'KiboDuelWinLessKibo' &&
            tables.find('common_condition', 15068)?.type === 0
        )
    if (Array.isArray(tokens) && tokens.length === 1 && tokens[0] === 15064)
        return (
            oneCostEnabled() &&
            tables.find('common_condition', 15064)?.name === 'KiboDuelCost' &&
            tables.find('common_condition', 15064)?.type === 0
        )
    if (Array.isArray(tokens) && tokens.length === 1 && tokens[0] === 15066)
        return firstHoldEnabled() && tables.find('common_condition', 15066)?.name === 'KiboDuelHold'
    if (Array.isArray(tokens) && tokens.length === 1 && tokens[0] === 15069)
        return lowHpEnabled() && tables.find('common_condition', 15069)?.name === 'KiboDuelWinLowHP'
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 15063 &&
        tokens[1] <= 8 &&
        [1, 2].includes(tokens[2]) &&
        tables.find('common_condition', 15063)?.name === 'KiboDuelEndWithAlive'
    )
}
export function npcEndAliveValue(tables, state, tokens, facts = new Map()) {
    if (!npcEndAliveRule(tables, tokens)) return null
    const key = 'npc-end-alive-committed-facts'
    if (!facts.has(key)) facts.set(key, progress(state))
    const root = facts.get(key)
    if (!root) return null
    if ([15064, 15069, 15066, 15068].includes(tokens[0])) {
        const value = committedFlag(
            root,
            { 15064: 'oneCostRoster', 15069: 'lowHpWin', 15066: 'firstHeld', 15068: 'fewSummonsWin' }[tokens[0]],
        )
        return value === null ? null : Number(value)
    }
    const count = BigInt(root.counts[tokens[2] + ':' + tokens[1]] ?? '0')
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
// Read before result publication/rewards/exit heal. Actor descriptors do not
// contain current HP: the authoritative values are in combat.entities.
export function recordNpcEndAlive(c, duel, outcome) {
    if (!enabled() || !naturalNpcConditionSettlement(c, outcome)) return false
    try {
        const run = c.state.combat.npcDuel,
            snapshot = run.team_elements,
            timing = arenaOutcomeTime(c, outcome)
        if (run.endAliveReceipt !== undefined) {
            if (
                !object(run.endAliveReceipt) ||
                run.endAliveReceipt.version !== 1 ||
                run.endAliveReceipt.generation !== run.generation ||
                run.endAliveReceipt.duelId !== duel.id
            )
                diagnose('unknown-existing-match-receipt')
            return false
        }
        if (
            !timing.known ||
            !object(snapshot) ||
            snapshot.version !== 1 ||
            snapshot.ownerId !== c.state.player.basic_info.id ||
            snapshot.generation !== run.generation ||
            snapshot.duelId !== duel.id ||
            !Array.isArray(snapshot.roster) ||
            snapshot.roster.length < 1 ||
            snapshot.roster.length > 8 ||
            snapshot.roster.some((row) => !object(row)) ||
            !object(run.actors)
        ) {
            diagnose('missing-current-entry-or-end-clock')
            return false
        }
        const actors = Object.values(run.actors).filter((actor) => actor.camp === 1),
            facts = []
        if (
            actors.length !== snapshot.roster.length ||
            new Set(snapshot.roster.map((row) => row.slot)).size !== actors.length
        ) {
            diagnose('entry-roster-size-differs')
            return false
        }
        for (const row of snapshot.roster) {
            const matched = actors.filter(
                    (actor) =>
                        actor.slot === row.slot &&
                        actor.source_guid === row.source_guid &&
                        actor.config_id === row.config_id,
                ),
                actor = matched[0],
                entity = actor && c.state.combat.entities?.[actor.uuid]
            if (
                !uint(row.config_id) ||
                !row.config_id ||
                !c.tables.find('pet', row.config_id) ||
                !guid(row.source_guid) ||
                !uint(row.slot) ||
                row.slot < 1 ||
                row.slot > 8 ||
                matched.length !== 1 ||
                !guid(actor.uuid) ||
                actor.uuid === '0' ||
                !entity ||
                entity.uuid !== actor.uuid ||
                !uint(entity.hp)
            ) {
                diagnose('unverifiable-final-roster-hp')
                return false
            }
            facts.push({
                uuid: actor.uuid,
                slot: row.slot,
                sourceGuid: row.source_guid,
                configId: row.config_id,
                hp: entity.hp,
            })
        }
        const remaining = facts.filter((row) => row.hp > 0).length,
            old = progress(c.state),
            key = outcome.result + ':' + remaining
        if (!old) return false
        if (old.revision === Number.MAX_SAFE_INTEGER || BigInt(old.counts[key] ?? '0') === maximum) {
            diagnose('end-fact-counter-exhausted')
            return false
        }
        const lowHpWin = lowHpWinFact(c, facts, outcome),
            oldLowHpWin = committedFlag(old, 'lowHpWin'),
            firstHold = firstHoldFact(c, facts),
            oldFirstHeld = committedFlag(old, 'firstHeld'),
            oneCostRoster = oneCostRosterFact(snapshot),
            oldOneCostRoster = committedFlag(old, 'oneCostRoster'),
            fewSummons = fewSummonsFact(c, facts, outcome, timing),
            oldFewSummons = committedFlag(old, 'fewSummonsWin')
        markAchievementSource(c.state, 'npc-end-alive')
        c.state.npcDuelEndProgress = {
            ...old,
            revision: old.revision + 1,
            counts: { ...old.counts, [key]: String(BigInt(old.counts[key] ?? '0') + 1n) },
            ...(fewSummons.known && fewSummons.matched && oldFewSummons !== null ? { fewSummonsWin: true } : {}),
            ...(lowHpWin.known && lowHpWin.matched && oldLowHpWin !== null ? { lowHpWin: true } : {}),
            ...(firstHold.known && firstHold.matched && oldFirstHeld !== null ? { firstHeld: true } : {}),
            ...(oneCostRoster.known && oneCostRoster.matched && oldOneCostRoster !== null
                ? { oneCostRoster: true }
                : {}),
        }
        c.state.combat.npcDuel = {
            ...run,
            endAliveReceipt: {
                version: 1,
                generation: run.generation,
                duelId: duel.id,
                result: outcome.result,
                reason: outcome.reason,
                atMs: timing.atMs,
                remaining,
                roster: facts,
                lowHpWin,
                firstHold,
                oneCostRoster,
                fewSummons,
            },
        }
        return true
    } catch {
        diagnose('end-state-source-unavailable')
        return false
    }
}
