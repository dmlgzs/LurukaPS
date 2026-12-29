import { petView } from '../roster-draft.js'
import { actorGuidMatcher } from '../roster-index.js'
import { readDraftField } from '../dirty-rows.js'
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

function heldItem(state, id, now) {
    return state.player.sbag_infos.items.some(
        (i) => i.itemid === id && i.itemnum > 0 && (!i.deadtime || i.deadtime > now),
    )
}

export function capturedWheels(tables, state, entries, petIds, now) {
    const result = {}
    for (const row of entries) {
        if (row.type !== 1 && row.type !== 3) continue
        const seen = new Set()
        result[row.type] = wheelLayout(row, (id) => {
            if (seen.has(id)) return false
            seen.add(id)
            if (row.type === 1) return petIds.has(id)
            const item = Number(id)
            return (
                Number.isSafeInteger(item) &&
                tables.find('common_item', item)?.rouletteType === 3 &&
                heldItem(state, item, now)
            )
        })
    }
    return result
}

export function roulettePayload(state) {
    return {
        roulettes: Object.values(readDraftField(state, 'roulettes') ?? {}).map((row) => {
            if (row.type === 1) {
                const keep = actorGuidMatcher(petView(state), row.guid?.filter((id) => id !== '0').length > 1)
                return wheelLayout(row, keep)
            }
            if (row.type !== 3) return row
            // Project an old ninth slot without deleting it from the save.
            const guid = (row.guid ?? []).slice(0, itemSlots)
            while (guid.length < itemSlots) guid.push('0')
            const pos = Number.isInteger(row.pos) && row.pos >= 0 && row.pos <= itemSlots ? row.pos : 0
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
    c.pushBefore('CSProtoAllRouletteInfoSync', roulettePayload(c.state))
}
export function registerRoulette(on) {
    on('SetRouletteItem', (c, r) => {
        const type = r.type,
            raw = r.guid ?? [],
            pos = r.pos ?? 0
        ensure(type === 1 || type === 3, 'Unknown roulette type')
        const slots = type === 3 ? itemSlots : puzzleSlots
        ensure(
            raw.length <= slots && Number.isInteger(pos) && pos >= 0 && pos <= slots,
            'Invalid roulette layout',
            ErrorCode.InvalidArgument,
        )
        const guid = raw.map(u64)
        while (guid.length < slots) guid.push('0')
        const selected = guid.filter((id) => id !== '0')
        ensure(new Set(selected).size === selected.length, 'Duplicate roulette item')
        const owns = type === 1 && actorGuidMatcher(petView(c.state), selected.length > 1)
        for (const id of selected) {
            if (type === 1) ensure(owns(id), 'Pet not owned')
            else {
                const number = Number(id),
                    item = c.tables.find('common_item', number)
                ensure(
                    Number.isSafeInteger(number) && item?.rouletteType === 3,
                    'Item cannot be placed in this roulette',
                )
                ensure(heldItem(c.state, number, c.now), 'Item not owned')
            }
        }
        ;(c.state.roulettes ??= {})[type] = { type, guid, pos }
        c.pushBefore('CSProtoAllRouletteInfoSync', roulettePayload(c.state))
        return {}
    })
}
