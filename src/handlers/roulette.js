import { petView } from '../roster-draft.js'
import { ensure } from './common.js'
import { u64 } from '../combat-state.js'
import { ErrorCode } from '../error-codes.js'
// Current quickRouletteStore.maxCount is8; petPuzzle's separate list is9.
const itemSlots = 8
export function roulettePayload(state) {
    return {
        roulettes: Object.values(state.roulettes ?? {}).map((row) => {
            const guid =
                row.type === 3
                    ? (row.guid ?? []).slice(0, itemSlots)
                    : row.type === 1
                      ? row.guid.map((id) => (id === '0' || petView(state).some((p) => p.guid === id) ? id : '0'))
                      : row.guid
            if (row.type === 3) while (guid.length < itemSlots) guid.push('0')
            // Project an old ninth slot without deleting it from the save.
            // A later explicit save replaces the whole user-selected layout.
            const pos =
                row.type === 3 && (!Number.isInteger(row.pos) || row.pos < 0 || row.pos > itemSlots) ? 0 : row.pos
            return { ...row, guid, pos }
        }),
    }
}
export function registerRoulette(on) {
    on('SetRouletteItem', (c, r) => {
        const type = r.type,
            raw = r.guid ?? [],
            pos = r.pos ?? 0
        ensure(type === 1 || type === 3, 'Unknown roulette type')
        const slots = type === 3 ? itemSlots : 9
        ensure(
            raw.length <= slots && Number.isInteger(pos) && pos >= 0 && pos <= slots,
            'Invalid roulette layout',
            ErrorCode.InvalidArgument,
        )
        const guid = raw.map(u64)
        while (guid.length < slots) guid.push('0')
        const selected = guid.filter((id) => id !== '0')
        ensure(new Set(selected).size === selected.length, 'Duplicate roulette item')
        for (const id of selected) {
            if (type === 1)
                ensure(
                    petView(c.state).some((p) => p.guid === id),
                    'Pet not owned',
                )
            else {
                const number = Number(id),
                    item = c.tables.find('common_item', number)
                ensure(
                    Number.isSafeInteger(number) && item?.rouletteType === 3,
                    'Item cannot be placed in this roulette',
                )
                ensure(
                    c.state.player.sbag_infos.items.some(
                        (i) => i.itemid === number && i.itemnum > 0 && (!i.deadtime || i.deadtime > c.now),
                    ),
                    'Item not owned',
                )
            }
        }
        ;(c.state.roulettes ??= {})[type] = { type, guid, pos }
        c.pushBefore('CSProtoAllRouletteInfoSync', roulettePayload(c.state))
        return {}
    })
}
