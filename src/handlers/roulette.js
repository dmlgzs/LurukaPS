import { petView } from '../roster-draft.js'
import { actorGuidMatcher } from '../roster-index.js'
import { readBag, readDraftField } from '../dirty-rows.js'
import { ensure } from './common.js'
import { u64 } from '../combat-state.js'
import { ErrorCode } from '../error-codes.js'
// Current quickRouletteStore.maxCount is8; petPuzzle's separate list is9.
const itemSlots = 8
const puzzleSlots = 9

function wheelLayout(row, keep) {
    const guid = Array.from({ length: row.type === 1 ? puzzleSlots : itemSlots }, (_, i) => {
        const id = row.guid?.[i]
        return id && id !== '0' && keep(id) ? id : '0'
    })
    const pos = Number.isInteger(row.pos) && guid[row.pos - 1] && guid[row.pos - 1] !== '0' ? row.pos : 0
    return { ...row, guid, pos }
}

// Only inspect the bag when a type-3 wheel contains an item. A different
// stack of the same configuration can remain usable after one expires.
function heldWheelItems(state, ids, now) {
    const wanted = new Set(
        ids
            .slice(0, itemSlots)
            .map(Number)
            .filter((id) => Number.isSafeInteger(id) && id > 0),
    )
    const held = new Set()
    if (!wanted.size) return held
    for (const item of readBag(state.player).items) {
        if (!wanted.has(item.itemid) || !(item.itemnum > 0) || (item.deadtime && item.deadtime <= now)) continue
        held.add(item.itemid)
        if (held.size === wanted.size) break
    }
    return held
}

export function capturedWheels(tables, state, entries, petIds, now) {
    const result = {}
    for (const row of entries) {
        if (row.type !== 1 && row.type !== 3) continue
        const seen = new Set()
        const held = row.type === 3 && heldWheelItems(state, row.guid ?? [], now)
        result[row.type] = wheelLayout(row, (id) => {
            if (seen.has(id)) return false
            seen.add(id)
            if (row.type === 1) return petIds.has(id)
            const item = Number(id)
            return Number.isSafeInteger(item) && tables.find('common_item', item)?.rouletteType === 3 && held.has(item)
        })
    }
    return result
}

export function roulettePayload(state, now, checkedItems) {
    return {
        roulettes: Object.values(readDraftField(state, 'roulettes') ?? {}).map((row) => {
            if (row.type === 1) {
                const keep = actorGuidMatcher(petView(state), row.guid?.filter((id) => id !== '0').length > 1)
                return wheelLayout(row, keep)
            }
            if (row.type !== 3) return row
            // A disconnect can interrupt refreshRouletteData before 6564.
            // Mask spent slots on the wire without rewriting the saved layout.
            const held = checkedItems ?? heldWheelItems(state, row.guid ?? [], now)
            const guid = Array.from({ length: itemSlots }, (_, index) => {
                const id = row.guid?.[index]
                return held.has(Number(id)) ? id : '0'
            })
            let pos = Number.isInteger(row.pos) && row.pos >= 0 && row.pos <= itemSlots ? row.pos : 0
            if (pos && Number(row.guid?.[pos - 1]) > 0 && guid[pos - 1] === '0') pos = 1
            return { ...row, guid, pos }
        }),
    }
}

// 6517 only updates ownership. The puzzle UI keeps its own nine-slot list until 6563.
export function detachPuzzlePets(c, ids) {
    const saved = readDraftField(c.state, 'roulettes')
    const row = saved?.[1]
    if (!row?.guid?.some((id) => ids.has(id))) return
    c.state.roulettes = { ...saved, 1: wheelLayout(row, (id) => !ids.has(id)) }
    c.pushBefore('CSProtoAllRouletteInfoSync', roulettePayload(c.state, c.now))
}
export function registerRoulette(on) {
    on('SetRouletteItem', (c, r) => {
        const type = r.type,
            raw = r.guid ?? [],
            pos = r.pos ?? 0
        ensure(type === 1 || type === 3, 'Unknown roulette type', ErrorCode.RouletteTypeNotExist)
        const slots = type === 3 ? itemSlots : puzzleSlots
        ensure(raw.length <= slots, 'Invalid roulette layout', ErrorCode.InvalidArgument)
        ensure(
            Number.isInteger(pos) && pos >= 0 && pos <= slots,
            'Invalid roulette selection',
            ErrorCode.SelectRoulettePosFail,
        )
        const guid = raw.map(u64)
        while (guid.length < slots) guid.push('0')
        const selected = guid.filter((id) => id !== '0')
        ensure(new Set(selected).size === selected.length, 'Duplicate roulette item', ErrorCode.ReqHasSameId)
        const owns = type === 1 && actorGuidMatcher(petView(c.state), selected.length > 1)
        const held = type === 3 ? heldWheelItems(c.state, selected, c.now) : undefined
        for (const id of selected) {
            if (type === 1) ensure(owns(id), 'Pet not owned', ErrorCode.PetNotExist)
            else {
                const number = Number(id),
                    item = c.tables.find('common_item', number)
                ensure(
                    Number.isSafeInteger(number) && item?.rouletteType === 3,
                    'Item cannot be placed in this roulette',
                )
                ensure(held.has(number), 'Item not owned', ErrorCode.ItemNotEnough)
            }
        }
        ;(c.state.roulettes ??= {})[type] = { type, guid, pos }
        c.pushBefore('CSProtoAllRouletteInfoSync', roulettePayload(c.state, c.now, held))
        return {}
    })
}
