import { randomInt as defaultRandom } from 'node:crypto'
import policy from '../configs/jiyi-pavillion-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { spend, spendCurrency } from './inventory.js'
import { ownedResourceCount } from './item-acquisition.js'
import {
    OPERATE,
    SETTLE,
    invitedGuests,
    keepJiyiBuff,
    lampHeld,
    publishJiyi,
    recentSales,
    requireJiyi,
    roundRow,
} from './jiyi-pavillion.js'
import { COIN, SLOT_DISH } from './jiyi-pavillion-tables.js'
import { grantRewards, parseRewards } from './rewards.js'

const ORDER = 0,
    EAT = 1,
    TIMEOUT = 2,
    STAFF = 3,
    GUEST = 4
const PRICE = [102, 112, 122],
    INCOME = [101, 111, 121]
const numbers = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
const reject = (value, message) => ensure(value, message, ErrorCode.JiyiPavillionAtyDate)
const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0)
const most = (values) => Math.max(0, ...values)
const round = (model, ledger) => {
    const [cost, ...extra] = parseRewards(roundRow(model, ledger).consume)
    ensure(cost?.itemtype === 10 && !extra.length, 'Unsupported operation cost', ErrorCode.JiyiPavillionConfig)
    return cost
}

// 15944 answers with the code that 15941 has to return.
export function startJiyiOperation(c) {
    const { model, ledger } = requireJiyi(c),
        cost = round(model, ledger)
    ensure(ledger.round.step === OPERATE, 'Round is not operating', ErrorCode.JiyiPavillionOperateStepNotMatch)
    ensure(
        cost.itemid === model.lamp.id && lampHeld(model, c.state) >= cost.itemnum,
        'Not enough lamp oil',
        ErrorCode.ItemNotEnough,
    )
    ensure(Object.keys(ledger.slots[SLOT_DISH] ?? {}).length, 'The menu is empty', ErrorCode.JiyiPavillionSlotLast)
    // A new evening ends the replay window of the previous reply.
    delete ledger.receipt
    ledger.code = 1 + (c.randomInt ?? defaultRandom)(0x7ffffffe)
    return { u32: ledger.code }
}

// Buffs a skill can arm, following nested skills inside the same round.
function reachableBuffs(model, skillIds) {
    const buffs = new Map(),
        seen = new Set()
    const arm = (id) => {
        const buff = model.buffs.get(id)
        if (!buff || buffs.has(id)) return
        buffs.set(id, buff)
        // Type 103 picks one of several further buffs.
        if (buff.type === 103) arm(buff.value)
    }
    for (const id of skillIds) {
        if (seen.has(id)) continue
        seen.add(id)
        for (const effectId of numbers(model.skills.get(id)?.effect_id)) {
            const effect = model.effects.get(effectId)
            if (effect && effect.type < 200) for (const value of [effect.value, effect.value2]) arm(value)
        }
    }
    return [...buffs.values()]
}
const dutySkills = (model, ledger) =>
    [1, 2, 3, 4].flatMap((type) =>
        Object.values(ledger.slots[type] ?? {}).map((id) => {
            const row = model.staffLevels.get(id)?.get(ledger.staffs[id])
            return { id, skills: [row?.skill_1, row?.skill_2].filter(Boolean) }
        }),
    )
const guestSkills = (model, ledger, id) => {
    const row = model.guestLevels.get(id)?.get(ledger.guests[id]?.level)
    return [row?.skill_1, row?.skill_2].filter(Boolean)
}
// The client simulates the evening, so a price is only checked against the
// largest value its own formula can reach with this staff and these guests.
function priceLimit(model, ledger, guests) {
    const buffs = reachableBuffs(model, [
            ...dutySkills(model, ledger).flatMap((staff) => staff.skills),
            ...[...guests].flatMap((id) => guestSkills(model, ledger, id)),
        ]),
        gain = (attrs) =>
            sum(
                buffs.filter((buff) => buff.type === 101 && attrs.includes(buff.value)),
                (buff) => buff.value2 * (buff.maxLevel || 1),
            ),
        kept = sum(
            ledger.buffs.filter((buff) => buff.attr === 101),
            (buff) => buff.value,
        ),
        wait = most(
            buffs
                .filter((buff) => buff.type === 302)
                .flatMap((buff) => numbers(String(buff.value4).replaceAll('#', '|')).filter((_, i) => i % 2)),
        ),
        taste = numbers(
            (roundRow(model, ledger).up_taste || model.levels.get(ledger.level).up_taste).replaceAll('#', '|'),
        ),
        satisfied = most(
            [...model.normalGuests, ...[...guests].map((id) => model.guests.get(id))].map((row) => row.satisfied_price),
        ),
        // Coins left under a plate are added to one order as they are.
        tip = most(buffs.filter((buff) => buff.type === 204).map((buff) => buff.value)),
        income =
            gain(INCOME) +
            kept +
            wait +
            10 * (most(model.combo.map((row) => row.bonus)) + most(taste.filter((_, i) => i % 2)))
    return (base) => {
        const dish = Math.floor((base * (1000 + gain(PRICE))) / 1000)
        return Math.floor((Math.floor((dish * satisfied) / 1000) * (1000 + income)) / 1000) + tip
    }
}

function dropChanges(model, effect, cast) {
    const params = cast.effect_params?.find((row) => row.effect_id === effect.id)?.params ?? cast.params ?? [],
        groups = new Set(),
        result = []
    reject(params.length % 3 === 0, 'Malformed material skill result')
    for (let i = 0; i < params.length; i += 3) {
        const [id, item, amount] = params.slice(i, i + 3),
            row = model.drops.get(id)
        reject(
            row?.dropId === effect.value &&
                row.itemId === item &&
                amount >= row.minValue &&
                amount <= row.maxValue &&
                !groups.has(row.dropGroupId),
            'Material skill result does not match its table',
        )
        groups.add(row.dropGroupId)
        result.push([item, amount])
    }
    return result
}

// Order events keep the sequence that decides which dishes a cost buff covers.
function replay(c, model, ledger, request, guests) {
    const orders = request.orders ?? [],
        pre = request.pre_skill_used ?? [],
        stock = new Map(),
        before = new Map(),
        charged = new Map(),
        missing = new Map(),
        casters = new Set(),
        duty = dutySkills(model, ledger)
    const held = (item) => {
        if (!stock.has(item)) {
            before.set(item, ownedResourceCount(c.state, 3, item))
            stock.set(item, before.get(item))
        }
        return stock.get(item)
    }
    const cast = (row) => {
        const skill = model.skills.get(row?.skill_id)
        if (!skill?.is_server) return
        const key = `${row.caster_type}:${row.caster_id}`,
            allowed =
                row.caster_type === STAFF
                    ? duty.find((staff) => staff.id === row.caster_id)?.skills
                    : row.caster_type === GUEST && guests.has(row.caster_id)
                      ? guestSkills(model, ledger, row.caster_id)
                      : undefined
        if (!allowed?.includes(skill.id) || casters.has(key)) return
        casters.add(key)
        for (const id of numbers(skill.effect_id)) {
            const effect = model.effects.get(id)
            if (effect?.type === 101) keepJiyiBuff(model, ledger, row.caster_type, row.caster_id, effect.value)
            else if (effect?.type === 301 || effect?.type === 302)
                for (const [item, amount] of dropChanges(model, effect, row))
                    stock.set(item, Math.max(0, held(item) + (effect.type === 301 ? amount : -amount)))
        }
    }
    const cook = (order) => {
        const active = ledger.buffs.filter((buff) => buff.attr === 701 && buff.left > 0),
            rate = Math.max(0, 1000 + sum(active, (buff) => buff.value))
        for (const { itemid, itemnum } of parseRewards(model.dishes.get(order.dish_id).cook_item)) {
            const amount = Math.ceil((itemnum * rate) / 1000),
                left = held(itemid) - amount
            // A cost skill fired between starting and recording a dish can
            // shift which dishes it covers. Tolerate two dishes, no more.
            if (left < 0) missing.set(itemid, (missing.get(itemid) ?? 0) - left)
            reject((missing.get(itemid) ?? 0) <= itemnum * 2, 'Orders use more materials than the player owns')
            stock.set(itemid, Math.max(0, left))
            charged.set(itemid, (charged.get(itemid) ?? 0) + amount + Math.min(0, left))
        }
        for (const buff of active) buff.left--
    }
    for (const row of pre) if (row.caster_type === STAFF) cast(row)
    const cooked = new Set()
    for (const event of request.order_events ?? []) {
        const type = event.event_type ?? ORDER,
            index = event.order_index ?? 0
        if (type === TIMEOUT) cast(pre[event.pre_skill_index ?? 0])
        else {
            reject(orders[index], 'Order event has no order')
            if (type === ORDER && !cooked.has(index)) {
                cooked.add(index)
                cook(orders[index])
            } else if (type === EAT) for (const row of orders[index].skill_used ?? []) cast(row)
        }
    }
    orders.forEach((order, index) => {
        if (!cooked.has(index)) cook(order)
    })
    return { stock, before, charged }
}

function addFavour(model, ledger, orders, guests) {
    const rate =
            1000 +
            sum(
                reachableBuffs(
                    model,
                    dutySkills(model, ledger).flatMap((staff) => staff.skills),
                ).filter((buff) => buff.type === 101 && buff.value === 403),
                (buff) => buff.value2,
            ),
        seen = new Set(),
        upgraded = []
    for (const { guest_id: id, guest_exp: claimed, dish_id, dish_level } of orders) {
        if (!id || !(claimed > 0) || seen.has(id)) continue
        reject(guests.has(id), 'An uninvited guest was served')
        seen.add(id)
        const guest = ledger.guests[id],
            levels = model.guestLevels.get(id),
            level = guest.level
        guest.exp += Math.min(claimed, Math.floor((model.dishLevels.get(dish_id).get(dish_level).exp * rate) / 1000))
        for (let need; (need = levels.get(guest.level)?.exp) && guest.exp >= need && levels.has(guest.level + 1);) {
            guest.exp -= need
            guest.level++
        }
        if (!levels.get(guest.level)?.exp) guest.exp = 0
        if (guest.level > level) upgraded.push({ guest_id: id, ...guest })
    }
    return upgraded
}

export function finishJiyiOperation(c, request) {
    const { model, ledger } = requireJiyi(c, request.activity_id),
        code = request.check_code
    // A lost reply is repeated with the same code and never pays twice.
    if (code && ledger.receipt?.code === code) return structuredClone(ledger.receipt.reply)
    ensure(
        ledger.round.step === OPERATE && code && ledger.code === code,
        'Operation does not match the started round',
        ErrorCode.JiyiPavillionOperateStepNotMatch,
    )
    const orders = request.orders ?? [],
        menu = new Set(Object.values(ledger.slots[SLOT_DISH])),
        guests = invitedGuests(ledger),
        limit = priceLimit(model, ledger, guests),
        cost = round(model, ledger)
    reject(orders.length <= policy.maxOrders, 'Too many orders')
    let sales = 0
    for (const order of orders) {
        const level = model.dishLevels.get(order.dish_id)?.get(order.dish_level),
            [price, ...extra] = order.price?.rewards ?? []
        reject(
            menu.has(order.dish_id) && ledger.dishes[order.dish_id] === order.dish_level && level,
            'Order dish does not match the menu',
        )
        const amount = price?.itemnum ?? 0,
            [base] = parseRewards(level.price)
        reject(
            !extra.length &&
                (!price || (price.itemtype === 10 && price.itemid === COIN)) &&
                base.itemid === COIN &&
                amount >= 0 &&
                amount <= limit(base.itemnum),
            'Order price is beyond its configured maximum',
        )
        sales += amount
    }
    // Guest skills belong to the level held before this evening's favour.
    const { stock, before, charged } = replay(c, model, ledger, request, guests),
        upgraded = addFavour(model, ledger, orders, guests),
        used = new Map()
    spendCurrency(c.state, cost.itemid, cost.itemnum)
    for (const [item, left] of stock) {
        const change = left - before.get(item)
        if (change < 0) used.set(item, -change)
        if (change > 0) grantRewards(c.tables, c.state, [{ itemtype: 3, itemid: item, itemnum: change }])
    }
    if (used.size) spend(c.state, used, 0, c.now)
    const rewards = sales ? grantRewards(c.tables, c.state, [{ itemtype: 10, itemid: COIN, itemnum: sales }]) : []
    const { operate } = ledger
    operate.sales += sales
    operate.count++
    operate.recent = [...operate.recent, sales].slice(-recentSales)
    operate.best = Math.max(operate.best ?? 0, sales)
    if ([2, 3, 4].every((type) => !Object.keys(ledger.slots[type] ?? {}).length))
        operate.chefRounds = [...(operate.chefRounds ?? []), ledger.round.id]
    ledger.round.step = SETTLE
    delete ledger.code
    const reply = {
        activity_id: model.activity.id,
        rewards: { rewards },
        operate: {
            history_sales: String(operate.sales),
            recent_sales: operate.recent,
            operate_count: operate.count,
        },
        cost: [...charged].map(([itemid, itemnum]) => ({ itemtype: 3, itemid, itemnum })),
        upgraded_guests: upgraded,
    }
    ledger.receipt = { code, reply }
    publishJiyi(c)
    return structuredClone(reply)
}
