import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const numbers = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map((part) => part.split('#').map(Number))

// Protocal.Cs.GrowupEventType (dump.cs 30081): effect types whose meaning is
// carried by the client proto enum. Types handled inside growup.js are listed
// too so the audit can compare the complete dispatch surface.
export const GROWUP_EFFECT_TYPES = Object.freeze([
    0, 1, 2, 3, 5, 6, 10, 13, 29, 32, 33, 34, 39, 41, 43, 47, 48, 50, 53,
])

// EScenarioMoneySpendType (dump.cs 3378).
export const MONEY_SPEND = Object.freeze({ TRAINING: 1 })

function kv(list, key, delta) {
    let row = list.find((value) => value.key === key)
    if (!row) list.push((row = { key, value: 0 }))
    ensure(uint(row.value + delta), 'Cultivation condition total overflow', ErrorCode.GameConfig)
    row.value += delta
}
function kkv(list, key1, key2, delta) {
    let row = list.find((value) => value.key1 === key1 && value.key2 === key2)
    if (!row) list.push((row = { key1, key2, value: 0 }))
    ensure(uint(row.value + delta), 'Cultivation condition total overflow', ErrorCode.GameConfig)
    row.value += delta
}
export function growupRuntime(entry) {
    return (entry.growupRuntime ??= {})
}
export function growupMoney(entry) {
    const value = growupRuntime(entry).money ?? 0
    ensure(uint(value), 'Saved cultivation money is malformed', ErrorCode.GameConfig)
    return value
}
export function addGrowupMoney(entry, g, amount, obtainType) {
    ensure(
        positive(amount) && uint(obtainType) && obtainType <= 4,
        'Malformed cultivation money gain',
        ErrorCode.GameConfig,
    )
    const next = growupMoney(entry) + amount
    ensure(uint(next), 'Cultivation money overflow', ErrorCode.GameConfig)
    growupRuntime(entry).money = next
    g.cond_accum_data ??= { event_money: [] }
    g.cond_round_data ??= { event_money: [], spend_money: [], effect_count: [] }
    kv(g.cond_accum_data.event_money, obtainType, amount)
    kv(g.cond_round_data.event_money, obtainType, amount)
}
export function spendGrowupMoney(entry, g, amount, spendType, typeId) {
    ensure(
        positive(amount) && uint(spendType) && spendType <= 4 && uint(typeId),
        'Malformed cultivation money cost',
        ErrorCode.GameConfig,
    )
    const current = growupMoney(entry)
    ensure(
        current >= amount,
        'Cultivation money is insufficient',
        ErrorCode.ActivityGrowUpCondLimit,
    )
    growupRuntime(entry).money = current - amount
    g.cond_round_data ??= { event_money: [], spend_money: [], effect_count: [] }
    kkv(g.cond_round_data.spend_money, spendType, typeId, amount)
}
function shopState(entry) {
    return (growupRuntime(entry).shop ??= { effect_enable_ids: [], limit_byall: [], limit_byday: [] })
}
function limit(list, id, value) {
    let row = list.find((entry) => entry.id === id)
    if (!row) list.push((row = { id, value: 0 }))
    ensure(uint(row.value + value), 'Cultivation limit overflow', ErrorCode.GameConfig)
    row.value += value
}

/**
 * Apply one game_events_cul_effect row whose type is not handled by
 * growup.js itself. Returns false when the type is outside this dispatch.
 *
 * The proto enum names (GrowupEventType) and the proto projections are the
 * evidence for each branch:
 *   GrowUp.condAccumData.eventMoney / condRoundData.eventMoney (EScenarioMoneyObtainType)
 *   GrowUp.condRoundData.spendMoney (EScenarioMoneySpendType, type id)
 *   GrowUp.randInfo (GrowUpRandIdInfo, checked by condition 80027)
 *   GrowUpShop.effectEnableIds / GrowUpShopGoodSubTypeData limits
 *   ActivityCreditCardBase for the credit card effect
 *   GrowUpStamina.maxStamina for the stamina cap effect
 * Arithmetic that is not named by a field stays a LOCAL inference and is
 * recorded in the audit report instead of being silently invented.
 */
export function applyGrowupScenarioEffect(system, entry, g, id, row, randomInt, depth = 0) {
    const param = numbers(row.param)
    const single = () => {
        ensure(
            param.length === 1 && param[0].length === 1 && positive(param[0][0]),
            `Malformed cultivation effect ${row.Id}`,
            ErrorCode.GameConfig,
        )
        return param[0][0]
    }
    switch (row.type) {
        case 32: {
            const [amount, obtainType] = param[0] ?? []
            ensure(
                param.length === 1 && param[0].length === 2 && positive(amount) && uint(obtainType) && obtainType <= 4,
                `Malformed cultivation money effect ${row.Id}`,
                ErrorCode.GameConfig,
            )
            addGrowupMoney(entry, g, amount, obtainType)
            return true
        }
        case 33: {
            const [amount, spendType] = param[0] ?? []
            ensure(
                param.length === 1 && param[0].length === 2 && positive(amount) && uint(spendType) && spendType <= 4,
                `Malformed cultivation money effect ${row.Id}`,
                ErrorCode.GameConfig,
            )
            spendGrowupMoney(entry, g, amount, spendType, 0)
            return true
        }
        case 34: {
            const [amount, cardType, count] = param[0] ?? []
            ensure(
                param.length === 1 &&
                    param[0].length === 3 &&
                    positive(amount) &&
                    positive(cardType) &&
                    positive(count) &&
                    count <= 0xffff,
                `Malformed cultivation credit effect ${row.Id}`,
                ErrorCode.GameConfig,
            )
            ensure(
                system.tables.get('game_events_cul_credit').some((value) => value.id === cardType),
                'Unknown cultivation credit card',
                ErrorCode.GameConfig,
            )
            const runtime = growupRuntime(entry)
            const card = (runtime.creditCard ??= {
                cur_money: 0,
                card_base: [],
                cur_liability: 0,
                history: [],
                total_loan_money: 0,
                type: 0,
            })
            ensure(
                uint(card.cur_money + amount) && uint(card.total_loan_money + amount),
                'Cultivation credit overflow',
                ErrorCode.GameConfig,
            )
            // ActivityCreditCardBase.curMoney / totalLoanMoney are the named
            // projections; liability repayment is not modelled here.
            card.cur_money += amount
            card.total_loan_money += amount
            for (let i = 0; i < count; i++)
                card.card_base.push({
                    day: g.cur_growup_stage,
                    stage: g.cur_stage,
                    money: amount,
                    type: cardType,
                })
            return true
        }
        case 39: {
            const good = single()
            ensure(
                system.tables.get('game_events_cul_shop').some((value) => value.id === good && value.systemId === id),
                'Unknown cultivation shop good',
                ErrorCode.GameConfig,
            )
            const shop = shopState(entry)
            if (!shop.effect_enable_ids.includes(good)) shop.effect_enable_ids.push(good)
            return true
        }
        case 41: {
            const eventId = single()
            const definition = system.tables
                .get('game_events_cul_event')
                .find((value) => value.id === eventId && value.systemId === id)
            ensure(definition, 'Unknown cultivation refresh event', ErrorCode.GameConfig)
            const record = g.evt_records.find((value) => value.id === eventId)
            if (
                g.event_datas.some((value) => value.event_id === eventId) ||
                (record?.complete_cnt ?? 0) >= definition.repeattime
            )
                return true
            const occupied = g.event_datas.some(
                (value) =>
                    !value.finish &&
                    system.tables
                        .get('game_events_cul_event')
                        .find((definitionRow) => definitionRow.id === value.event_id)?.postype ===
                        definition.postype,
            )
            if (occupied) return true
            ensure(system.condition(definition.unlockCondition, g), 'Cultivation refresh event is locked')
            const first = system.eventSteps(eventId).find((step) => step.isFirstStep === 1)
            ensure(first, 'Missing cultivation event first step', ErrorCode.ActivityGrowUpInvalidEvent)
            const event = { event_id: eventId, finish: false, duration: definition.duration }
            system.setEventStep(event, first)
            g.event_datas.push(event)
            return true
        }
        case 43: {
            const [varId, operation, value] = param[0] ?? []
            ensure(
                param.length === 1 && param[0].length === 3 && positive(varId) && operation === 1 && uint(value),
                `Malformed cultivation random value ${row.Id}`,
                ErrorCode.GameConfig,
            )
            const target = g.rand_info.find((entryValue) => entryValue.id === varId)
            if (!target) g.rand_info.push({ id: varId, value })
            else {
                ensure(uint(target.value + value), 'Cultivation random value overflow', ErrorCode.GameConfig)
                target.value += value
            }
            return true
        }
        case 47:
        case 48: {
            const [goodsType, value] = param[0] ?? []
            ensure(
                param.length === 1 && param[0].length === 2 && positive(goodsType) && uint(value),
                `Malformed cultivation limit effect ${row.Id}`,
                ErrorCode.GameConfig,
            )
            ensure(
                system.tables
                    .get('game_events_cul_goodstype')
                    .some((rowValue) => rowValue.id === goodsType && rowValue.systemId === id),
                'Unknown cultivation goods type',
                ErrorCode.GameConfig,
            )
            const shop = shopState(entry)
            limit(row.type === 47 ? shop.limit_byall : shop.limit_byday, goodsType, value)
            return true
        }
        case 50: {
            ensure(depth < 8, 'Cultivation random effect is too deep', ErrorCode.GameConfig)
            const pool = numbers(row.param).map(([effectId, weight]) => ({ effectId, weight }))
            ensure(
                pool.length &&
                    pool.every((value) => positive(value.effectId) && uint(value.weight)) &&
                    pool.some((value) => value.weight > 0),
                `Malformed cultivation random effect ${row.Id}`,
                ErrorCode.GameConfig,
            )
            const chosen = system.weighted(pool, 'weight', randomInt)
            const nested = system.tables
                .get('game_events_cul_effect')
                .find((value) => value.Id === chosen.effectId)
            ensure(nested, 'Cultivation random effect is missing', ErrorCode.GameConfig)
            system.effects(g, id, String(chosen.effectId), randomInt, depth + 1, entry)
            return true
        }
        case 53: {
            const value = single()
            const config = system.config(id)
            const maximum = (g.growup_stamina.max_stamina ?? config.maxStamina) + value
            ensure(uint(maximum), 'Cultivation stamina cap overflow', ErrorCode.GameConfig)
            g.growup_stamina.max_stamina = maximum
            g.growup_stamina.stamina = Math.min(maximum, g.growup_stamina.stamina)
            return true
        }
        default:
            return false
    }
}
