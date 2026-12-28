import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { permanentHeroFavorRecords } from './hero-favor-ownership.js'
import { effectiveFormationManager } from './formation-scope.js'
import { readDraftField } from './dirty-rows.js'

// Both current rows12235|2|1 explicitly require equipping one soul on any
// hero. The general meaning of selector2 is not recovered: support only this
// exact visible goal, not other selectors/counts or old task-node evidence.
export function journeySoulWearRule(tokens) {
    return tokens.length === 3 && tokens[0] === 12235 && tokens[1] === 2 && tokens[2] === 1
}

export function wornSoulHeroes(tables, state) {
    // This shared roster validates permanent ownership, temporary/foreign
    // identities, duplicate GUIDs/configs and the current hero projection. It
    // does not require favor=1; the main character remains eligible to wear.
    const owned = permanentHeroFavorRecords(tables, state),
        souls = readDraftField(state.player, 'soulessence_infos')?.soulessences
    ensure(Array.isArray(souls), 'Invalid owned journey soul roster', ErrorCode.GameConfig)
    const byGuid = new Map()
    for (const soul of souls) {
        ensure(
            soul && typeof soul === 'object' && !Array.isArray(soul),
            'Invalid owned journey soul record',
            ErrorCode.GameConfig,
        )
        if (soul.trail || soul.trial || soul.is_trial || soul.abyss) continue
        const guid = Number(soul.guid)
        ensure(
            Number.isSafeInteger(guid) && guid > 0 && guid <= 0xffffffff && !byGuid.has(guid),
            'Duplicate or invalid owned journey soul identity',
            ErrorCode.GameConfig,
        )
        byGuid.set(guid, soul)
    }
    const worn = new Set()
    for (const { actor, id } of owned) {
        const guid = Number(actor.wguid ?? 0)
        ensure(
            Number.isSafeInteger(guid) && guid >= 0 && guid <= 0xffffffff,
            'Invalid journey soul binding identity',
            ErrorCode.GameConfig,
        )
        if (!guid) continue
        const soul = byGuid.get(guid)
        if (!soul || String(soul.wear_hero) !== id) continue
        ensure(tables.find('soulessence', soul.id), 'Worn journey soul configuration unavailable', ErrorCode.GameConfig)
        worn.add(id)
    }
    return worn
}
export function journeySoulWearValue(tables, state, tokens) {
    if (!journeySoulWearRule(tokens)) return null
    return Number(wornSoulHeroes(tables, state).size > 0)
}
export function journeyTeamSoulRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) &&
        tokens[0] === 15038 &&
        tokens[1] === 0 &&
        tokens[2] === 0 &&
        tokens[3] > 0 &&
        tables.find('common_condition', 15038)?.name === 'TeamWishSoulnessence'
    )
}
function currentTeam(state) {
    const managers = state.player && readDraftField(state.player, 'group_mgrs')
    ensure(Array.isArray(managers), 'Invalid team soul formation managers', ErrorCode.GameConfig)
    const manager = effectiveFormationManager(state, true)
    if (!manager) return { manager, group: null }
    ensure(Array.isArray(manager.groups), 'Invalid team soul formation groups', ErrorCode.GameConfig)
    const group = manager.groups.find((r) => r.id === manager.cur_group)
    ensure(!group || Array.isArray(group.heros), 'Invalid team soul formation slots', ErrorCode.GameConfig)
    return { manager, group }
}
export function journeyTeamSoulSignature(state) {
    const { manager, group } = currentTeam(state)
    return JSON.stringify([
        manager?.type ?? 0,
        manager?.cur_group ?? 0,
        (group?.heros ?? []).map((s) => String(s?.hero_id ?? '0')),
    ])
}
export function journeyTeamSoulValue(tables, state, tokens) {
    if (!journeyTeamSoulRule(tables, tokens)) return null
    const { group } = currentTeam(state)
    if (!group) return 0
    const worn = wornSoulHeroes(tables, state),
        selected = new Set(group.heros.map((s) => String(s?.hero_id ?? '0')))
    return [...selected].filter((id) => id !== '0' && worn.has(id)).length
}
