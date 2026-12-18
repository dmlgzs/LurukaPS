import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { growupDefinitions, growupActiveEffects } from './growup-definition-index.js'
import { addGrowupCounter, addGrowupSpend } from './growup-counters.js'
import policy from '../configs/growup-finance-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
export function hasGrowupFinance(tables, systemId) {
    return growupDefinitions(tables).credits.has(systemId)
}
export function initializeGrowupFinance(system, entry, id) {
    if (!hasGrowupFinance(system.tables, id)) return
    entry.growupFinance = {
        version: 1,
        system_id: id,
        run_guid: entry.growup.guid,
        data: { cur_money: 0, cur_liability: 0, card_base: [], history: [], total_loan_money: 0, type: 0 },
    }
}
export function growupFinanceState(system, g, id) {
    if (!hasGrowupFinance(system.tables, id)) return null
    const saved = system.permanentEntries.get(g)?.growupFinance
    ensure(
        saved?.version === 1 &&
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
    const amount = previewGrowupMoney(system.tables, g, id, base, source)
    ensure(uint(amount) && uint(wallet.cur_money + amount), 'Cultivation money overflow', ErrorCode.GameConfig)
    wallet.cur_money += amount
    if (amount > 0)
        for (const { effect, status } of growupActiveEffects(system.tables, g, id))
            if (effect.type === 64) status.cur_count = (status.cur_count ?? 0) + 1
    addGrowupCounter(g, 'event_money', amount, source)
    return amount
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
    wallet.cur_liability = wallet.card_base.reduce((sum, bill) => sum + bill.money, 0)
    return { bankrupt: false, paid: due }
}
export function spendGrowupMoney(system, g, id, amount, way, type = 0) {
    if (!amount && !hasGrowupFinance(system.tables, id)) return
    const wallet = growupFinanceState(system, g, id)
    ensure(wallet && uint(amount), 'Invalid cultivation money payment', ErrorCode.GameConfig)
    ensure(
        wallet.cur_money >= amount,
        'Insufficient cultivation money',
        way === 1
            ? ErrorCode.ActivityGrowUpTrainCostError
            : way === 3
              ? ErrorCode.ActivityGrowUpShopCostError
              : ErrorCode.ItemNotEnough,
    )
    wallet.cur_money -= amount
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
    ensure(uint(wallet.cur_liability + amount), 'Cultivation liability overflow', ErrorCode.GameConfig)
    wallet.card_base.push({ day: 0, stage, money: amount, type: kind })
    wallet.cur_liability += amount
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
    return { data: { activity_id: activityId, datas: structuredClone(entry.growupFinance.data) } }
}
export function publishGrowupCredit(c, catalog, force = false) {
    for (const row of catalog.rows) {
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
