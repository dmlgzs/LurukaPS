import { heroView } from './roster-draft.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export function selectedSouls(state, requested) {
    const items = new Map()
    for (const item of state.player.soulessence_infos.soulessences) {
        if (!requested.has(item.guid)) continue
        ensure(!items.has(item.guid), 'Ambiguous soul material identity', ErrorCode.GameConfig)
        items.set(item.guid, item)
    }
    return items
}

// The hero's wguid is also used to resolve battle attributes. An old
// one-sided binding must protect the instance even if wear_hero is empty.
export function soulMaterials(state, guids) {
    if (!guids.length) return
    const items = selectedSouls(state, new Set(guids))
    const equipped = new Set()
    for (const hero of heroView(state)) if (hero.wguid) equipped.add(hero.wguid)
    return {
        items,
        worn: (item) => (!!item.wear_hero && item.wear_hero !== '0') || equipped.has(item.guid),
    }
}
