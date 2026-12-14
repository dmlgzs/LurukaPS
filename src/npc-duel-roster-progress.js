import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/npc-duel-roster-progress-policy.json' with { type: 'json' }
import { npcOriginalPetCost, NPC_ORIGINAL_COST_SOURCE } from './npc-duel-original-cost.js'
import { naturalNpcConditionSettlement } from './npc-duel-condition-progress.js'
import { arenaOutcomeTime } from './npc-kibo-outcome-time.js'

const object = (value) => value && typeof value === 'object' && !Array.isArray(value),
    uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
    positive = (value) => uint(value) && value > 0,
    guid = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && BigInt(value) <= 0xffffffffffffffffn,
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[npc-duel-roster-progress] ' +
                JSON.stringify({ reason, action: 'preserve-history-settle-match-normally' }),
        )
    } catch {
        /* Optional progress cannot block settlement. */
    }
}
function configured() {
    return (
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.rosterSize === 8 &&
        policy.sameElements === 'nonempty-intersection-of-all-eight-element-sets' &&
        policy.differentElements === 'pairwise-disjoint-element-sets' &&
        policy.completion === 'existing-natural-npc-settlement-win-loss-draw' &&
        policy.quit === 'exclude' &&
        policy.legacy === 'no-entry-element-snapshot-no-credit'
    )
}
function elementSet(value) {
    const list = Array.isArray(value)
        ? value
        : String(value ?? '')
              .split('|')
              .map(Number)
    return list.length > 0 && list.every(positive) && new Set(list).size === list.length
        ? [...list].sort((a, b) => a - b)
        : null
}
export function npcRosterElementMode(lists) {
    if (!configured() || !Array.isArray(lists) || lists.length !== 8) return null
    const sets = lists.map(elementSet)
    if (sets.some((row) => !row)) return null
    if (sets[0].some((element) => sets.every((row) => row.includes(element)))) return 1
    return new Set(sets.flat()).size === sets.flat().length ? 2 : 0
}
export function captureNpcRosterElements(tables, state, infos, generation) {
    if (
        !configured() ||
        !positive(state.player?.basic_info?.id) ||
        !positive(generation) ||
        !Array.isArray(infos) ||
        infos.length < 1 ||
        infos.length > 8
    )
        return null
    const roster = infos.map((info, index) => ({
        slot: index + 1,
        source_guid: info.pet_guid?.guid,
        config_id: info.pet_conf_id,
        elements: elementSet(tables.find('pet', info.pet_conf_id)?.element),
        original_cost: npcOriginalPetCost(tables, info.pet_conf_id),
    }))
    if (
        roster.some((row) => !guid(row.source_guid) || !positive(row.config_id) || !row.elements) ||
        new Set(roster.map((row) => row.source_guid)).size !== roster.length
    ) {
        diagnose('unavailable-entry-element-snapshot')
        return null
    }
    return {
        version: 1,
        ownerId: state.player.basic_info.id,
        generation,
        duelId: state.multiCampaign.duel_id,
        roster,
        cost_source: NPC_ORIGINAL_COST_SOURCE,
    }
}
function ledger(state) {
    const owner = state.player?.basic_info?.id,
        saved = state.npcDuelRosterProgress
    if (!positive(owner)) return null
    if (saved === undefined) return { version: 1, ownerId: owner, revision: 0, counts: { 1: 0, 2: 0 } }
    if (
        !object(saved) ||
        saved.version !== 1 ||
        saved.ownerId !== owner ||
        !uint(saved.revision) ||
        !object(saved.counts) ||
        Object.keys(saved.counts).some((key) => !['1', '2'].includes(key)) ||
        !uint(saved.counts[1]) ||
        !uint(saved.counts[2]) ||
        saved.revision !== saved.counts[1] + saved.counts[2]
    ) {
        diagnose('unverifiable-completion-history')
        return null
    }
    return saved
}
export function npcRosterElementRule(tables, tokens) {
    const condition = tables.find('common_condition', 15060)
    return (
        configured() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 15060 &&
        [1, 2].includes(tokens[1]) &&
        condition?.name === 'KiboDuelTeamElement' &&
        condition.type === 0
    )
}
export function npcRosterElementValue(tables, state, tokens) {
    if (!npcRosterElementRule(tables, tokens)) return null
    const saved = ledger(state)
    return saved ? saved.counts[tokens[1]] : null
}
export function recordNpcRosterElementCompletion(c, duel, outcome) {
    if (!configured() || !naturalNpcConditionSettlement(c, outcome)) return false
    const run = c.state.combat.npcDuel,
        snapshot = run.team_elements
    if (run.rosterElementReceipt !== undefined) {
        const old = run.rosterElementReceipt
        if (!object(old) || old.version !== 1 || old.generation !== run.generation || old.duelId !== duel.id)
            diagnose('unknown-existing-run-receipt')
        return false
    }
    const timing = arenaOutcomeTime(c, outcome)
    if (!timing.known) {
        diagnose('unproven-natural-outcome-clock')
        return false
    }
    if (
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
        diagnose('missing-or-unknown-entry-snapshot')
        return false
    }
    // A known smaller admitted team does not satisfy "carry8". It is not
    // missing data, and must not produce a misleading corruption warning.
    if (snapshot.roster.length < 8) return false
    const actors = Object.values(run.actors).filter((actor) => actor.camp === 1)
    if (
        actors.length !== 8 ||
        new Set(snapshot.roster.map((row) => row.slot)).size !== 8 ||
        new Set(snapshot.roster.map((row) => row.source_guid)).size !== 8 ||
        snapshot.roster.some(
            (row, index) =>
                row.slot !== index + 1 ||
                !actors.some(
                    (actor) =>
                        actor.slot === row.slot &&
                        actor.source_guid === row.source_guid &&
                        actor.config_id === row.config_id,
                ),
        )
    ) {
        diagnose('entry-snapshot-does-not-match-admitted-actors')
        return false
    }
    const mode = npcRosterElementMode(snapshot.roster.map((row) => row.elements))
    if (mode === null) diagnose('unavailable-entry-elements')
    if (!mode) return false
    const old = ledger(c.state)
    if (!old) return false
    if (!uint(old.counts[mode] + 1) || !uint(old.revision + 1)) {
        diagnose('completion-counter-overflow')
        return false
    }
    markAchievementSource(c.state, 'npc-roster')
    c.state.npcDuelRosterProgress = {
        ...old,
        revision: old.revision + 1,
        counts: { ...old.counts, [mode]: old.counts[mode] + 1 },
    }
    c.state.combat.npcDuel = {
        ...run,
        rosterElementReceipt: {
            version: 1,
            generation: run.generation,
            duelId: duel.id,
            mode,
            result: outcome.result,
            reason: outcome.reason,
            atMs: timing.atMs,
            snapshot: structuredClone(snapshot),
        },
    }
    return true
}
