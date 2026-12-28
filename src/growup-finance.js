import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { growupDefinitions, growupActiveEffects } from './growup-definition-index.js'
import { addGrowupCounter, addGrowupSpend } from './growup-counters.js'
import { recordGrowupDebtSpent } from './growup-achievement-facts.js'
import policy from '../configs/growup-finance-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const shopDebtCaches = new WeakMap()

export function growupShopDebtTerms(tables, systemId, good) {
    let cache = shopDebtCaches.get(tables)
    if (!cache) shopDebtCaches.set(tables, (cache = new Map()))
    const key = `${systemId}:${good.id}:${good.debt}`
    if (cache.has(key)) return cache.get(key)
    const text = String(good.debt ?? ''),
        tuples = /^\d+#\d+(?:\|\d+#\d+)*$/.test(text)
            ? text.split('|').map((tuple) => tuple.split('#').map(Number))
            : [],
        definitions = tables.get('game_events_cul_credit'),
        valid =
            tuples.length > 0 &&
            new Set(tuples.map(([money]) => money)).size === tuples.length &&
            tuples.every(
                ([money, type]) =>
                    money > 0 &&
                    uint(money) &&
                    uint(type) &&
                    definitions.some((row) => row.eventsid === systemId && row.id === type),
            ),
        total = tuples.reduce((sum, [money]) => sum + money, 0),
        terms = valid && uint(total) ? { total, bills: tuples.map(([money, type]) => ({ money, type })) } : null
    cache.set(key, terms)
    if (!terms)
        console.warn(
            '[growup-shop]',
            JSON.stringify({
                event: 'unsupported-debt-definition',
                systemId,
                goodId: good.id,
                debt: text,
                action: 'not-for-sale-no-charge',
            }),
        )
    return terms
}

export function addGrowupShopDebt(system, g, id, good) {
    ensure(
        policy.creditPurchase === 'deposit-now-balance-after-next-examination' &&
            policy.creditDebt?.value === 'current-credit-category-reference-capture-verified' &&
            policy.creditDebt?.due === 'current-stage-after-next-examination',
        'Cultivation shop credit policy is unavailable',
        ErrorCode.GameConfig,
    )
    const wallet = growupFinanceState(system, g, id),
        terms = growupShopDebtTerms(system.tables, id, good)
    ensure(
        wallet &&
            terms &&
            uint(g.cur_stage) &&
            g.cur_stage >= 1 &&
            g.cur_stage <= 3 &&
            uint(wallet.total_loan_money + terms.total),
        'Cultivation shop debt is malformed or overflows',
        ErrorCode.GameConfig,
    )
    // Introduction14201 explicitly says to pay the balance after the next
    // examination. The dictionary value is NOT a number of training days.
    // Official capture20261218212110 lines3141/3153/3163/3173 confirms type2.
    issueGrowupBills(
        wallet,
        terms.bills.map((bill) => ({ day: 0, stage: g.cur_stage, ...bill })),
    )
}

function issueGrowupBills(wallet, bills) {
    const amount = bills.reduce((sum, bill) => sum + bill.money, 0)
    ensure(
        uint(amount) && uint(wallet.total_loan_money + amount),
        'Cultivation issued debt overflow',
        ErrorCode.GameConfig,
    )
    wallet.card_base.push(...bills)
    wallet.history.push(...bills.map((bill) => ({ history: { ...bill }, card_type: 0 })))
    wallet.total_loan_money += amount
    // Official pending bills are not curLiability. Positive arrears were not
    // observed; insolvency continues to use the separately approved LOCAL rule.
}

function upgradeFinance(saved) {
    if (saved.version !== 1) return
    const data = saved.data
    ensure(
        Array.isArray(data?.card_base) && Array.isArray(data.history),
        'Legacy cultivation bills are malformed',
        ErrorCode.GameConfig,
    )
    const bills = [...data.card_base, ...data.history.filter((row) => row.card_type === 1).map((row) => row.history)],
        pending = data.card_base.reduce((sum, bill) => sum + bill.money, 0),
        total = bills.reduce((sum, bill) => sum + bill.money, 0)
    ensure(
        bills.every((bill) => bill && [bill.day, bill.stage, bill.money, bill.type].every(uint)) &&
            uint(pending) &&
            uint(total),
        'Legacy cultivation finance cannot be reconciled from known bills',
        ErrorCode.GameConfig,
    )
    if (data.cur_liability !== pending || !data.history.every((row) => row.card_type === 1)) {
        if (!saved.migrationBlocked) {
            saved.migrationBlocked = 'unknown-legacy-accounting-preserved'
            console.warn(
                '[growup-finance]',
                JSON.stringify({ event: saved.migrationBlocked, action: 'preserve-no-guessed-backfill' }),
            )
        }
        return
    }
    saved.migration = { from: 1, original: structuredClone(data), basis: 'known-local-future-bill-schema' }
    data.cur_liability = 0
    data.total_loan_money = total
    data.history.push(...bills.map((bill) => ({ history: { ...bill }, card_type: 0 })))
    saved.version = 2
}
export function hasGrowupFinance(tables, systemId) {
    return growupDefinitions(tables).credits.has(systemId)
}
export function initializeGrowupFinance(system, entry, id) {
    if (!hasGrowupFinance(system.tables, id)) return
    entry.growupFinance = {
        version: 2,
        system_id: id,
        run_guid: entry.growup.guid,
        data: { cur_money: 0, cur_liability: 0, card_base: [], history: [], total_loan_money: 0, type: 0 },
    }
}
export function growupFinanceState(system, g, id) {
    if (!hasGrowupFinance(system.tables, id)) return null
    const saved = system.permanentEntries.get(g)?.growupFinance
    ensure(
        [1, 2].includes(saved?.version) &&
            saved.system_id === id &&
            saved.run_guid === g.guid &&
            uint(saved.data?.cur_money) &&
            uint(saved.data?.cur_liability) &&
            Array.isArray(saved.data.card_base) &&
            Array.isArray(saved.data.history) &&
            uint(saved.data.total_loan_money),
        'Cultivation finance has no valid current-run provenance',
        ErrorCode.GameConfig,
    )
    upgradeFinance(saved)
    return saved.data
}
export function previewGrowupMoney(tables, g, id, base, source = 0) {
    ensure(uint(base) && uint(source), 'Invalid cultivation money gain', ErrorCode.GameConfig)
    let rate = 10000
    for (const { effect, status } of growupActiveEffects(tables, g, id)) {
        if (effect.type === 38 || (source === 2 && effect.type === 46)) rate += Number(effect.param)
        if (source === 3 && effect.type === 45) rate += Number(effect.param)
        if (effect.type === 64) {
            const [initial, decay] = effect.param.split('#').map(Number)
            rate += Math.max(0, initial - (status.cur_count ?? 0) * decay)
        }
    }
    ensure(uint(rate), 'Invalid cultivation money modifier', ErrorCode.GameConfig)
    const amount = Number((BigInt(base) * BigInt(rate)) / 10000n)
    ensure(uint(amount), 'Cultivation money reward overflow', ErrorCode.GameConfig)
    return amount
}
export function gainGrowupMoney(system, g, id, base, source = 0) {
    const wallet = growupFinanceState(system, g, id)
    ensure(wallet, 'Cultivation money gain has no current run', ErrorCode.GameConfig)
    const amount = previewGrowupMoney(system.tables, g, id, base, source),
        currentSchema = system.permanentEntries.get(g)?.growupFinance.version === 2,
        repaid = currentSchema ? Math.min(wallet.cur_liability, amount) : 0,
        available = amount - repaid
    if (repaid)
        ensure(
            policy.immediateLiability?.credit === 'repay-before-spendable-income' &&
                policy.immediateLiability.counter === 'net-spendable-income',
            'Cultivation immediate liability policy is unavailable',
            ErrorCode.GameConfig,
        )
    ensure(uint(amount) && uint(wallet.cur_money + available), 'Cultivation money overflow', ErrorCode.GameConfig)
    wallet.cur_liability -= repaid
    wallet.cur_money += available
    wallet.type = source
    // Unclassified version1 accounting retains its prior behavior; never
    // reinterpret a saved future-bill total as current debt on a new receipt.
    addGrowupCounter(g, 'event_money', available, source)
    return available
}

export function settleGrowupExamFinance(system, entry, id, stage, now, trialId) {
    if (!hasGrowupFinance(system.tables, id)) return { bankrupt: false, paid: 0 }
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.humanApproved === true &&
            policy.bankruptcy === 'close-current-run-preserve-history-no-success-ending' &&
            policy.debt === 'current-stage-and-due-training-day',
        'LOCAL cultivation finance policy is unavailable',
        ErrorCode.GameConfig,
    )
    const g = entry.growup,
        wallet = growupFinanceState(system, g, id),
        config = system.config(id),
        stageForDay = (day) => {
            let end = 0
            for (let phase = 1; phase <= 3; phase++) {
                end += config[`trainingDayNum${phase}`]
                if (day <= end) return phase
            }
            return 4
        },
        dueBills = wallet.card_base.filter((bill) => (bill.stage || stageForDay(bill.day)) <= stage),
        due = dueBills.reduce((sum, bill) => sum + bill.money, 0)
    ensure(uint(due), 'Cultivation due liability is malformed', ErrorCode.GameConfig)
    if (wallet.cur_money < due) {
        const failure = {
            origin: 'LOCAL',
            run_guid: g.guid,
            trial_id: trialId,
            stage,
            time: now,
            balance: wallet.cur_money,
            due,
            credit_card: structuredClone(wallet),
            growup: structuredClone(g),
        }
        entry.growupFailedRuns = { ...entry.growupFailedRuns, [g.guid]: failure }
        const fresh = system.fresh(id)
        for (const key of ['final_wins', 'end_data', 'outside_datas', 'outside_score', 'cond_accum_data'])
            fresh[key] = g[key]
        entry.growup = fresh
        entry.growupRuntime = { bankruptcy: { run_guid: g.guid, trial_id: trialId, time: now } }
        return { bankrupt: true, paid: 0 }
    }
    for (const bill of dueBills) {
        spendGrowupMoney(system, g, id, bill.money, 4, bill.type)
        // Current day-change UI0601ab38 selects card_type1 as paid bills.
        wallet.history.push({ history: { ...bill }, card_type: 1 })
    }
    wallet.card_base = wallet.card_base.filter((bill) => !dueBills.includes(bill))
    return { bankrupt: false, paid: due }
}
export function spendGrowupMoney(system, g, id, amount, way, type = 0) {
    if (!amount && !hasGrowupFinance(system.tables, id)) return
    const wallet = growupFinanceState(system, g, id)
    ensure(wallet && uint(amount), 'Invalid cultivation money payment', ErrorCode.GameConfig)
    const shortfall = Math.max(0, amount - wallet.cur_money),
        eventDebt = way === 2 && system.permanentEntries.get(g)?.growupFinance.version === 2
    ensure(
        !shortfall || eventDebt,
        'Insufficient cultivation money',
        way === 1
            ? ErrorCode.ActivityGrowUpTrainCostError
            : way === 3
              ? ErrorCode.ActivityGrowUpShopCostError
              : ErrorCode.ItemNotEnough,
    )
    if (shortfall) {
        ensure(
            policy.immediateLiability?.debit === 'scripted-event-shortfall-only' &&
                policy.immediateLiability.loanCounter === 'unchanged-no-scheduled-bill' &&
                uint(wallet.cur_liability + shortfall),
            'Cultivation immediate liability overflows or is unsupported',
            ErrorCode.GameConfig,
        )
        wallet.cur_liability += shortfall
        // LOCAL16044 counts only accepted new sponsorship spending. Future
        // bills, existing liability and repayments cannot create this fact.
        recordGrowupDebtSpent(system.permanentEntries.get(g), shortfall)
    }
    wallet.cur_money = Math.max(0, wallet.cur_money - amount)
    wallet.type = 0
    addGrowupSpend(g, way, type, amount)
}
export function growupTrainingPrice(system, g, id, base) {
    let rate = 10000n
    for (const { effect } of growupActiveEffects(system.tables, g, id))
        if (effect.type === 37) rate = (rate * BigInt(effect.param)) / 10000n
    return Number((BigInt(base) * rate) / 10000n)
}
export function addGrowupStageDebt(system, g, id, text) {
    const wallet = growupFinanceState(system, g, id),
        parts = text.split('#').map(Number),
        [amount, stage, kind] = parts
    // Current type34 rows and opening descriptions schedule base liabilities
    // for examinations1/2/3. Other tuple shapes remain unsupported.
    ensure(
        wallet && parts.length === 3 && parts.every(uint) && stage >= 1 && stage <= 3 && kind === 1,
        'Unsupported cultivation stage debt tuple',
        ErrorCode.GameConfig,
    )
    issueGrowupBills(wallet, [{ day: 0, stage, money: amount, type: kind }])
}
export function growupCreditSnapshot(tables, entry, systemId, activityId) {
    if (!hasGrowupFinance(tables, systemId)) return null
    if (!entry.growup?.cur_starting_id)
        return {
            data: {
                activity_id: activityId,
                datas: { cur_money: 0, cur_liability: 0, card_base: [], history: [], total_loan_money: 0, type: 0 },
            },
        }
    if (!entry.growupFinance || entry.growupFinance.run_guid !== entry.growup.guid) return null
    upgradeFinance(entry.growupFinance)
    return { data: { activity_id: activityId, datas: structuredClone(entry.growupFinance.data) } }
}
export function publishGrowupCredit(c, catalog, force = false, rows = catalog.rows) {
    for (const row of rows) {
        if (row.type !== 60 || !hasGrowupFinance(catalog.tables, row.systemId)) continue
        const entry = c.state.activities?.[row.id]
        if (!entry) continue
        const payload = growupCreditSnapshot(catalog.tables, entry, row.systemId, row.id)
        if (!payload) continue
        const signature = JSON.stringify(payload)
        if (force || entry.growupCreditSyncSignature !== signature) {
            c.pushBefore('CSProtoSyncGrowupCreditCardData', payload)
            entry.growupCreditSyncSignature = signature
        }
    }
}
