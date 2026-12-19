import contracts from '../configs/growup-ending-rewards.json' with { type: 'json' }
import { ensure, GameError } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { grantRewards } from './rewards.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const supportedSource = (v) => ['trial-completion', 'sweep-completion'].includes(v)
const systems = new Set(contracts.rules.map((row) => row.systemId))

function directory(entry, owner) {
    const saved = entry.growupEndingRewards
    if (saved === undefined) return { version: 1, owner_id: owner, receipts: {}, pending: {} }
    ensure(
        object(saved) &&
            saved.version === 1 &&
            saved.owner_id === owner &&
            object(saved.receipts) &&
            object(saved.pending),
        'Cultivation ending reward ledger is malformed',
        ErrorCode.GameConfig,
    )
    return saved
}
function replace(entry, ledger, run, receipt, pending) {
    const next = { ...ledger, receipts: { ...ledger.receipts }, pending: { ...ledger.pending } }
    if (receipt) next.receipts[run] = receipt
    if (pending) next.pending[run] = pending
    else delete next.pending[run]
    entry.growupEndingRewards = next
}
function pending(c, row, entry, ledger, receipt, reason, facts) {
    const next = { ending_id: receipt.ending_id, source: receipt.source, reason, ...(facts ? { facts } : {}) }
    if (JSON.stringify(ledger.pending[receipt.run_guid]) === JSON.stringify(next)) return false
    replace(entry, ledger, receipt.run_guid, undefined, next)
    console.warn(
        '[growup-ending-reward]',
        JSON.stringify({
            event: 'pending-reward',
            activity: row.id,
            run_guid: receipt.run_guid,
            ending: receipt.ending_id,
            reason,
        }),
    )
    return false
}
export function growupEndingRewardFacts(tables, systemId, snapshot, completion) {
    const finals = snapshot.trails
        .map((result) =>
            tables
                .get('game_events_cul_trial')
                .find((row) => row.systemId === systemId && row.trialId === result.trail_id),
        )
        .filter((row) => row?.phase === 3)
    ensure(finals.length === 1, 'Cultivation ending reward has no unique final trial', ErrorCode.GameConfig)
    return {
        version: 1,
        system_id: systemId,
        ending_id: snapshot.id,
        starting_id: snapshot.starting_ids.length === 1 ? snapshot.starting_ids[0] : null,
        trial_id: finals[0].trialId,
        difficulty: finals[0].difficult,
        completed_before: completion ? [...completion.completedBefore] : null,
        final_score: String(snapshot.top_rating),
    }
}
export function growupEndingRewardRule(tables, facts, source) {
    ensure(
        contracts.version === 1 && Array.isArray(contracts.rules),
        'Cultivation ending reward contracts are malformed',
        ErrorCode.GameConfig,
    )
    const matching = contracts.rules.filter(
        (row) =>
            row.systemId === facts.system_id &&
            row.startingId === facts.starting_id &&
            row.endingId === facts.ending_id &&
            row.difficulty === facts.difficulty &&
            row.sources.includes(source) &&
            (row.history === 'any' ||
                (row.history === 'first' &&
                    Array.isArray(facts.completed_before) &&
                    !facts.completed_before.includes(facts.ending_id))),
    )
    ensure(matching.length <= 1, 'Ambiguous cultivation ending reward contract', ErrorCode.GameConfig)
    const rule = matching[0]
    if (!rule) return null
    const trial = tables
        .get('game_events_cul_trial')
        .find((row) => row.systemId === facts.system_id && row.trialId === facts.trial_id)
    if (
        !trial ||
        trial.phase !== 3 ||
        trial.ending !== facts.ending_id ||
        trial.difficult !== facts.difficulty ||
        !tables.find('currency', rule.currency)
    )
        return null
    ensure(
        uint(rule.amount) &&
            rule.amount > 0 &&
            uint(rule.currency) &&
            rule.currency > 0 &&
            typeof rule.key === 'string',
        'Cultivation ending reward quantity is malformed',
        ErrorCode.GameConfig,
    )
    return rule
}
function settle(c, catalog, row, entry, receipt, facts) {
    const ledger = directory(entry, c.id),
        old = ledger.receipts[receipt.run_guid]
    if (Object.hasOwn(ledger.receipts, receipt.run_guid)) {
        ensure(
            object(old) &&
                old.ending_id === receipt.ending_id &&
                uint(old.currency) &&
                old.currency > 0 &&
                uint(old.amount) &&
                old.amount > 0,
            'Cultivation ending reward receipt is malformed',
            ErrorCode.GameConfig,
        )
        return false
    }
    if (!supportedSource(receipt.source)) return pending(c, row, entry, ledger, receipt, 'unverified-imported-history')
    ensure(
        facts?.version === 1 && facts.system_id === row.systemId && facts.ending_id === receipt.ending_id,
        'Cultivation ending reward provenance differs',
        ErrorCode.GameConfig,
    )
    const rule = growupEndingRewardRule(catalog.tables, facts, receipt.source)
    if (!rule) return pending(c, row, entry, ledger, receipt, 'unobserved-reward-conditions', facts)
    grantRewards(catalog.external, c.state, [{ itemtype: 10, itemid: rule.currency, itemnum: rule.amount }])
    replace(entry, ledger, receipt.run_guid, {
        ending_id: receipt.ending_id,
        currency: rule.currency,
        amount: rule.amount,
        contract: rule.key,
        source: receipt.source,
        time: c.now,
        facts,
    })
    return true
}
export function awardGrowupEnding(c, catalog, row, entry, receipt, snapshot, completion) {
    if (!systems.has(row.systemId)) return false
    return settle(
        c,
        catalog,
        row,
        entry,
        receipt,
        growupEndingRewardFacts(catalog.tables, row.systemId, snapshot, completion),
    )
}
export function recoverGrowupEndingRewards(c, catalog, row, entry, permanent, validateSnapshot) {
    if (!systems.has(row.systemId) || !permanent) return
    for (const receipt of Object.values(permanent.endings)) {
        const ledger = directory(entry, c.id)
        if (ledger.receipts[receipt.run_guid]) continue
        if (!supportedSource(receipt.source)) {
            pending(c, row, entry, ledger, receipt, 'unverified-imported-history')
            continue
        }
        const facts = ledger.pending[receipt.run_guid]?.facts
        if (facts) {
            settle(c, catalog, row, entry, receipt, facts)
            continue
        }
        const snapshots = (entry.growup?.end_data?.complete_end ?? []).filter(
            (record) =>
                record.id === receipt.ending_id &&
                Array.isArray(record.trails) &&
                record.trails.length === 3 &&
                record.trails.every((trial) => trial.guid === receipt.run_guid),
        )
        if (snapshots.length !== 1) {
            pending(c, row, entry, ledger, receipt, 'missing-complete-local-snapshot')
            continue
        }
        let identity
        try {
            identity = validateSnapshot(snapshots[0])
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            pending(c, row, entry, ledger, receipt, 'unverifiable-historical-ending')
            continue
        }
        if (
            identity.run_guid !== receipt.run_guid ||
            JSON.stringify(identity.assist_ids) !== JSON.stringify(receipt.assist_ids)
        ) {
            pending(c, row, entry, ledger, receipt, 'historical-snapshot-identity-differs')
            continue
        }
        settle(c, catalog, row, entry, receipt, growupEndingRewardFacts(catalog.tables, row.systemId, snapshots[0]))
    }
}
