import policy from '../configs/npc-duel-condition-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function requirePolicy() {
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.approved === true &&
            policy.victory === 'first-credited-win-per-duel-entry' &&
            policy.participation === 'natural-settlement-after-real-start' &&
            policy.duelType === 1 &&
            policy.duelMode === 1 &&
            policy.backfill === false,
        'NPC condition counter policy is unsupported',
        ErrorCode.FunctionClosed,
    )
}
function ledger(state) {
    const saved = state.npcDuelConditionProgress
    if (saved === undefined) return null
    ensure(
        object(saved) &&
            saved.version === 1 &&
            object(saved.winsByEntry) &&
            uint(saved.participations) &&
            uint(saved.revision),
        'Malformed NPC condition progress',
        ErrorCode.GameConfig,
    )
    for (const [id, win] of Object.entries(saved.winsByEntry))
        ensure(
            /^[1-9]\d*$/.test(id) &&
                positive(Number(id)) &&
                object(win) &&
                positive(win.npcId) &&
                positive(win.generation),
            'Malformed NPC first-win source',
            ErrorCode.GameConfig,
        )
    ensure(
        Object.keys(saved.winsByEntry).length <= saved.participations,
        'NPC wins exceed recorded natural settlements',
        ErrorCode.GameConfig,
    )
    return saved
}
export function npcDuelConditionRule(tokens) {
    if (!Array.isArray(tokens) || !tokens.every(uint)) return false
    const supported =
        (tokens[0] === 13071 &&
            tokens.length === 6 &&
            tokens.slice(1, 5).every((value) => value === 0) &&
            positive(tokens[5])) ||
        (tokens[0] === 15071 && tokens.length === 3 && tokens[1] === 1 && positive(tokens[2]))
    if (supported) requirePolicy()
    return supported
}
export function npcDuelConditionFacts(state) {
    const saved = ledger(state)
    return {
        victories: Object.keys(saved?.winsByEntry ?? {}).length,
        participations: saved?.participations ?? 0,
        revision: saved?.revision ?? 0,
    }
}
export function npcDuelConditionValue(tokens, state) {
    if (!npcDuelConditionRule(tokens)) return null
    const facts = npcDuelConditionFacts(state)
    return tokens[0] === 13071 ? facts.victories : facts.participations
}
export function naturalNpcConditionSettlement(c, outcome) {
    const run = c.state.combat?.npcDuel
    if (
        !run ||
        run.result ||
        c.state.multiCampaign?.arena_status !== 4 ||
        ![1, 2, 3].includes(outcome?.result) ||
        ![1, 2].includes(outcome?.reason) ||
        !Number.isFinite(run.regular_started_at) ||
        !Number.isFinite(run.intro_completed_at) ||
        run.map_id !== c.state.world.map_id ||
        c.state.multiCampaign.duel_id !== run.duel_id
    )
        return false
    const duel = c.tables.find('kibo_duel', run.duel_id)
    return duel?.type === 1 && duel.duelMode === 1
}
export function recordNpcDuelConditionSettlement(c, duel, outcome) {
    if (!naturalNpcConditionSettlement(c, outcome)) return false
    requirePolicy()
    const run = c.state.combat.npcDuel
    ensure(
        duel.id === run.duel_id && positive(duel.worldSpawnerId) && positive(run.generation),
        'NPC condition settlement source is unavailable',
        ErrorCode.GameConfig,
    )
    const receipt = {
        version: 1,
        generation: run.generation,
        duelId: duel.id,
        npc: duel.worldSpawnerId,
        result: outcome.result,
        reason: outcome.reason,
    }
    if (run.conditionCounterReceipt !== undefined) {
        ensure(
            object(run.conditionCounterReceipt) &&
                Object.keys(run.conditionCounterReceipt).length === Object.keys(receipt).length &&
                Object.entries(receipt).every(([key, value]) => run.conditionCounterReceipt[key] === value),
            'Conflicting NPC condition settlement receipt',
            ErrorCode.GameConfig,
        )
        return false
    }
    const previous = ledger(c.state),
        winsByEntry = { ...previous?.winsByEntry }
    const participations = (previous?.participations ?? 0) + 1,
        revision = (previous?.revision ?? 0) + 1
    ensure(uint(participations) && uint(revision), 'NPC condition progress exhausted', ErrorCode.GameConfig)
    if (outcome.result === 1 && !winsByEntry[duel.id])
        winsByEntry[duel.id] = { npcId: duel.worldSpawnerId, generation: run.generation }
    c.state.npcDuelConditionProgress = { version: 1, winsByEntry, participations, revision }
    c.state.combat = { ...c.state.combat, npcDuel: { ...run, conditionCounterReceipt: receipt } }
    return true
}
