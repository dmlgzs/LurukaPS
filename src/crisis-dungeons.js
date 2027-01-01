import { requireCrisisChallenge } from './crisis-kind.js'
import { markAchievementSource } from './dirty-rows.js'
import { chestsFor } from './stamina-chest-rules.js'
import { dropRowsFor } from './world-objects.js'
import { soloDungeonHistory, soloTimeFields } from './solo-dungeon-history.js'
import { campaignElapsedMillis } from './solo-campaign-time.js'
import policy from '../configs/crisis-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards } from './rewards.js'
import { grantDungeonStarRow } from './dungeon-star-rewards.js'

const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const positive = (v) => uint(v) && v > 0
export function requireCrisisPolicy() {
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.officiallyVerified === false &&
            typeof policy.enabled === 'boolean' &&
            typeof policy.approved === 'boolean',
        'Malformed crisis reward policy',
        ErrorCode.GameConfig,
    )
    ensure(
        policy.enabled && policy.approved && object(policy.approvedChoices),
        'Crisis reward policy is pending',
        ErrorCode.FunctionClosed,
    )
    ensure(
        ['first-victory-per-condition', 'per-paid-share'].includes(policy.challengeRewards) &&
            ['one-paid-claim', 'repeat-paid-claims'].includes(policy.paidClaims) &&
            policy.approvedChoices.challengeRewards === policy.challengeRewards &&
            policy.approvedChoices.paidClaims === policy.paidClaims &&
            policy.score === 'zero-until-authoritative-formula',
        'Crisis reward model has no explicit approved selection',
        ErrorCode.FunctionClosed,
    )
    return policy
}
export function crisisDefinition(tables, id) {
    const entry = tables.find('dungeon_crisiscrusade', id),
        dungeon = entry && tables.find('dungeon', entry.dungeonId)
    ensure(entry && dungeon, 'Crisis dungeon definition is missing', ErrorCode.DungeonConfNotExist)
    requireCrisisChallenge(entry)
    const boxes = chestsFor(tables, 4, dungeon.id)
    ensure(boxes.length > 0, 'Crisis chest definition is missing', ErrorCode.NoStaminaBoxDropConf)
    ensure(boxes.length === 1, 'Crisis chest definition is ambiguous', ErrorCode.GameConfig)
    const chest = boxes[0],
        costs = parseRewards(chest.need),
        challenges = String(entry.challengeReward ?? '')
            .split('|')
            .map(Number)
    ensure(
        chest.firstclear === 0 &&
            chest.multimes === 1 &&
            positive(chest.drop) &&
            positive(chest.time) &&
            costs.length === 1 &&
            costs[0].itemtype === 10 &&
            [411, 412].includes(costs[0].itemid) &&
            positive(costs[0].itemnum) &&
            challenges.length === 3 &&
            challenges.every(positive),
        'Crisis chest or challenge reward model is unsupported',
        ErrorCode.FunctionClosed,
    )
    return { entry, dungeon, chest, costs, challenges }
}
function ledger(state) {
    const value = state.crisisDungeons
    if (value === undefined) return { version: 1, revision: 0, records: {}, victories: {}, claims: {} }
    ensure(
        object(value) &&
            value.version === 1 &&
            uint(value.revision) &&
            object(value.records) &&
            object(value.victories) &&
            object(value.claims),
        'Malformed crisis result ledger',
        ErrorCode.GameConfig,
    )
    return value
}
export function crisisRevision(state) {
    return ledger(state).revision
}
export function crisisClearCount(state) {
    let count = 0
    for (const [id, row] of Object.entries(ledger(state).records))
        count = Math.min(0xffffffff, count + validateRecord(row, id).clear_count)
    return count
}
export function crisisVictoryFacts(state) {
    return Object.entries(ledger(state).victories).map(([key, row]) => {
        ensure(String(row?.instance_id) === key, 'Crisis victory identity is damaged', ErrorCode.GameConfig)
        return victoryReceipt(state, {
            kind: 'crisis',
            instance_id: row.instance_id,
            entrust_id: row.entry_id,
            dungeon_id: row.dungeon_id,
            map_id: row.map_id,
        })
    })
}
export function crisisDifficultyClearCount(state, minimum) {
    ensure(positive(minimum), 'Invalid crisis difficulty threshold', ErrorCode.GameConfig)
    let count = 0
    for (const [key, row] of Object.entries(ledger(state).victories)) {
        ensure(String(row?.instance_id) === key, 'Crisis victory identity is damaged', ErrorCode.GameConfig)
        const receipt = victoryReceipt(state, {
            kind: 'crisis',
            instance_id: row.instance_id,
            entrust_id: row.entry_id,
            dungeon_id: row.dungeon_id,
            map_id: row.map_id,
        })
        if (receipt.difficulty !== undefined && receipt.difficulty >= minimum) count = Math.min(0xffffffff, count + 1)
    }
    return count
}
function draft(state) {
    const old = ledger(state)
    markAchievementSource(state, 'crisis')
    state.crisisDungeons = {
        ...old,
        records: { ...old.records },
        victories: { ...old.victories },
        claims: { ...old.claims },
    }
    return state.crisisDungeons
}
export function crisisRunKey(run) {
    ensure(
        run?.kind === 'crisis' &&
            Number.isSafeInteger(run.instance_id) &&
            run.instance_id > 0 &&
            positive(run.entrust_id) &&
            positive(run.dungeon_id) &&
            positive(run.map_id),
        'Crisis result has no canonical run identity',
        ErrorCode.GameConfig,
    )
    return String(run.instance_id)
}
const milliseconds = (v) => typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v) && BigInt(v) <= 0xffffffffffffffffn
function validateRecord(row, entryId) {
    ensure(
        object(row) &&
            String(row.entry_id) === String(entryId) &&
            positive(row.entry_id) &&
            positive(row.dungeon_id) &&
            positive(row.clear_count) &&
            uint(row.achieved_mask) &&
            row.achieved_mask <= 7 &&
            uint(row.last_star_mask) &&
            row.last_star_mask <= 7 &&
            (row.last_star_mask & row.achieved_mask) === row.last_star_mask &&
            row.score === 0 &&
            milliseconds(row.clearance_time) &&
            uint(row.success_time),
        'Malformed crisis result record',
        ErrorCode.GameConfig,
    )
    return row
}
function matchesRun(row, run) {
    return (
        object(row) &&
        row.instance_id === run.instance_id &&
        row.entry_id === run.entrust_id &&
        row.dungeon_id === run.dungeon_id &&
        row.map_id === run.map_id
    )
}
function victoryReceipt(state, run) {
    const row = ledger(state).victories[crisisRunKey(run)]
    if (row === undefined) return undefined
    ensure(
        matchesRun(row, run) &&
            ((row.difficulty === undefined && row.entrust_type === undefined) ||
                (positive(row.difficulty) && positive(row.entrust_type))) &&
            uint(row.star_mask) &&
            row.star_mask <= 7 &&
            (run.star_mask === undefined || row.star_mask === run.star_mask) &&
            row.score === 0 &&
            milliseconds(row.clearance_time) &&
            typeof row.over_star_notified === 'boolean' &&
            Array.isArray(row.over_stars) &&
            row.over_stars.length <= 3 &&
            new Set(row.over_stars.map((r) => r?.star)).size === row.over_stars.length &&
            row.over_stars.every(
                (r) =>
                    object(r) &&
                    positive(r.star) &&
                    r.star <= 3 &&
                    (row.star_mask >>> (r.star - 1)) & 1 &&
                    object(r.rewards) &&
                    (r.rewards.src === undefined || positive(r.rewards.src)) &&
                    Array.isArray(r.rewards.rewards) &&
                    r.rewards.rewards.length > 0 &&
                    r.rewards.rewards.every(
                        (v) => object(v) && v.itemtype === 10 && v.itemid === 413 && positive(v.itemnum),
                    ),
            ),
        'Crisis victory receipt is malformed or belongs to another run',
        ErrorCode.GameConfig,
    )
    return row
}
function validateClaim(row, run, boxId) {
    ensure(
        matchesRun(row, run) &&
            positive(row.box_id) &&
            (boxId === undefined || row.box_id === boxId) &&
            positive(row.claims) &&
            positive(row.shares) &&
            row.claims <= row.shares &&
            [411, 412].includes(row.paid_currency) &&
            positive(row.cost_per_share) &&
            Number.isSafeInteger(row.paid_amount) &&
            row.paid_amount > 0 &&
            row.paid_amount === row.shares * row.cost_per_share &&
            uint(row.last_time) &&
            Array.isArray(row.rewards) &&
            row.rewards.every((v) => object(v) && positive(v.itemtype) && positive(v.itemid) && positive(v.itemnum)),
        'Crisis chest receipt is malformed or belongs to another run or box',
        ErrorCode.GameConfig,
    )
    return row
}
// Current challenge pools are fixed currency413. Reject a changed model before
// granting: the combat result fork only needs a private player attribute branch.
export function crisisChallengeRewards(tables, config, mask, shares = 1) {
    ensure(uint(mask) && mask <= 7 && positive(shares), 'Invalid crisis challenge reward mask', ErrorCode.GameConfig)
    if (!mask) return []
    const output = [],
        source = tables.get('drop')
    for (let index = 0; index < 3; index++) {
        if (!((mask >>> index) & 1)) continue
        const dropId = config.challenges[index]
        const rows = dropRowsFor(source, dropId)
        ensure(
            rows.length === 1 &&
                rows[0].dropId === dropId &&
                rows[0].dropGroupId === 1 &&
                rows[0].type === 10 &&
                rows[0].itemId === 413 &&
                positive(rows[0].weight) &&
                rows[0].tacticsGroup === 0 &&
                rows[0].tacticsWeight === 0 &&
                positive(rows[0].minValue) &&
                rows[0].minValue === rows[0].maxValue &&
                !rows[0].param,
            'Crisis challenge reward pool requires another supported model',
            ErrorCode.FunctionClosed,
        )
        const amount = rows[0].minValue * shares
        ensure(positive(amount), 'Crisis challenge reward amount overflow', ErrorCode.GameConfig)
        output.push({ star: index + 1, rewards: [{ itemtype: 10, itemid: 413, itemnum: amount }] })
    }
    return output
}
function grantStars(tables, state, rows) {
    if (!rows.length) return []
    // grantRewards currency413 mutates attrs only. Its battle-pass acquisition
    // producer replaces its own small ledger; no borrowed combat/home roots write.
    state.player = {
        ...state.player,
        attr_infos: { ...state.player.attr_infos, attrs: state.player.attr_infos.attrs.map((row) => ({ ...row })) },
    }
    // Same 9518 first-star grant as commissions. TODO: verify the source
    // against a crisis-specific capture when one is available.
    return rows.map((row) => grantDungeonStarRow(tables, state, row.star, row.rewards))
}
export function recordCrisisVictory(tables, state, run, mask, now, fresh = false, { singlePlayer = false } = {}) {
    if (!fresh) return false
    const key = crisisRunKey(run),
        old = ledger(state),
        prior = victoryReceipt(state, run),
        config = crisisDefinition(tables, run.entrust_id)
    ensure(
        config.dungeon.id === run.dungeon_id &&
            positive(config.entry.difficulty) &&
            positive(config.entry.difftype) &&
            config.chest.worldmapcityid === run.map_id &&
            run.battle_complete === true &&
            uint(mask) &&
            mask <= 7 &&
            uint(now) &&
            positive(run.end_time) &&
            uint(run.battle_start_time) &&
            run.end_time >= run.battle_start_time,
        'Crisis victory is detached from its finished run',
        ErrorCode.GameConfig,
    )
    if (prior) {
        ensure(
            prior.entry_id === run.entrust_id && prior.dungeon_id === run.dungeon_id && prior.star_mask === mask,
            'Crisis victory identity was reused',
            ErrorCode.GameConfig,
        )
        return false
    }
    const previous =
            old.records[run.entrust_id] === undefined
                ? undefined
                : validateRecord(old.records[run.entrust_id], run.entrust_id),
        // LOCAL importedStatusZeroStars: crisisSurprise.history is display
        // data. Only settled records establish previously awarded stars.
        achieved = previous?.achieved_mask ?? 0,
        count = (previous?.clear_count ?? 0) + 1,
        revision = old.revision + 1,
        elapsed = run.clearance_time_ms ?? campaignElapsedMillis(run)
    ensure(
        !previous || previous.dungeon_id === run.dungeon_id,
        'Crisis result history belongs to another dungeon',
        ErrorCode.GameConfig,
    )
    ensure(
        uint(achieved) &&
            achieved <= 7 &&
            positive(count) &&
            positive(revision) &&
            Number.isSafeInteger(elapsed) &&
            elapsed >= 0,
        'Malformed crisis result history',
        ErrorCode.GameConfig,
    )
    // Pending policy never grants. The normal entrance must call the gate;
    // this factual writer can still safely record a trusted recovery witness.
    let overStars = []
    if (policy.approved && policy.enabled) {
        const chosen = requireCrisisPolicy()
        if (chosen.challengeRewards === 'first-victory-per-condition')
            overStars = grantStars(tables, state, crisisChallengeRewards(tables, config, mask & ~achieved))
    }
    const value = draft(state)
    value.revision = revision
    value.records[run.entrust_id] = {
        entry_id: run.entrust_id,
        dungeon_id: run.dungeon_id,
        clear_count: count,
        achieved_mask: achieved | mask,
        last_star_mask: mask,
        score: 0,
        clearance_time: String(elapsed),
        success_time: now,
        ...soloTimeFields(previous, run, mask, singlePlayer && !state.sharedTeamRun),
    }
    value.victories[key] = {
        instance_id: run.instance_id,
        map_id: run.map_id,
        entry_id: run.entrust_id,
        dungeon_id: run.dungeon_id,
        // Current Lua and native DifficultyStr use difficulty, not difftype.
        // Keep the actual winning definition; old receipts remain untouched.
        difficulty: config.entry.difficulty,
        entrust_type: config.entry.difftype,
        // Only the live local settlement supplies this witness. A restored
        // aggregate or missing canonical-team state alone is not old history.
        ...(singlePlayer && state.entrust?.run === run && !state.sharedTeamRun
            ? { player_mode: 1, ...(uint(run.hero_deaths) ? { hero_deaths: run.hero_deaths } : {}) }
            : {}),
        star_mask: mask,
        score: 0,
        clearance_time: String(elapsed),
        over_stars: overStars,
        over_star_notified: false,
    }
    return true
}
// Administrative clear. `mask` turns the stars met so far into the wanted ones;
// without it the record goes. Victory receipts stay: they are facts of real runs.
export function setCrisisRecord(tables, state, id, mask, now) {
    const { dungeon } = crisisDefinition(tables, id),
        saved = ledger(state).records[id],
        old = saved && validateRecord(saved, id),
        value = draft(state)
    value.revision++
    ensure(positive(value.revision), 'Crisis revision overflow', ErrorCode.GameConfig)
    if (!mask) {
        delete value.records[id]
        return
    }
    const achieved_mask = mask(old?.achieved_mask ?? 0),
        { bestSoloTime, ...rest } = old ?? {}
    const stars = (n) => (n & 1) + ((n >> 1) & 1) + ((n >> 2) & 1)
    value.records[id] = {
        clear_count: 1,
        clearance_time: '0',
        success_time: now,
        ...rest,
        ...(bestSoloTime?.stars <= stars(achieved_mask) ? { bestSoloTime } : {}),
        entry_id: id,
        dungeon_id: dungeon.id,
        achieved_mask,
        last_star_mask: (old?.last_star_mask ?? achieved_mask) & achieved_mask,
        score: 0,
    }
}
export function crisisDungeonSnapshot(tables, state) {
    return {
        camp: Object.entries(ledger(state).records).map(([id, saved]) => {
            const row = validateRecord(saved, id)
            const config = crisisDefinition(tables, row.entry_id)
            ensure(
                config.dungeon.id === row.dungeon_id &&
                    uint(row.last_star_mask) &&
                    row.last_star_mask <= 7 &&
                    row.score === 0 &&
                    /^\d+$/.test(row.clearance_time),
                'Malformed crisis snapshot record',
                ErrorCode.GameConfig,
            )
            return soloDungeonHistory(row.dungeon_id, row.entry_id, config.chest.worldmapcityid, row)
        }),
    }
}
export function crisisOverStarRewardSnapshot(state, run) {
    const row = victoryReceipt(state, run)
    return row && !row.over_star_notified && row.over_stars.length ? { data: structuredClone(row.over_stars) } : null
}
export function markCrisisOverStarRewardSent(state, run) {
    const key = crisisRunKey(run),
        row = victoryReceipt(state, run)
    if (!row || row.over_star_notified || !row.over_stars.length) return
    draft(state).victories[key] = { ...row, over_star_notified: true }
}
export function crisisClaimReceipt(state, run, boxId) {
    const row = ledger(state).claims[crisisRunKey(run)]
    return row === undefined ? undefined : validateClaim(row, run, boxId)
}
export function saveCrisisClaimReceipt(state, run, receipt) {
    const key = crisisRunKey(run),
        row = {
            ...receipt,
            instance_id: run.instance_id,
            entry_id: run.entrust_id,
            dungeon_id: run.dungeon_id,
            map_id: run.map_id,
        }
    validateClaim(row, run, receipt.box_id)
    draft(state).claims[key] = row
}
