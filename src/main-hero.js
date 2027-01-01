import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { tableExportManifest } from './table-source.js'
import { homeCondition } from './home-grid.js'
import { preparedSystemAccess } from './system-access.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const forms = new WeakMap()
const FORM_SYSTEM = 45

export function mainHeroConfigId(tables, sex) {
    const key = Number(sex) === 1 ? 'AVATAR_HERO_ID_MALE' : 'AVATAR_HERO_ID_FEMALE'
    const id = Number(tables.get('game').find((row) => row.title === key)?.value)
    if (!Number.isInteger(id) || id <= 0) throw Error(`Missing ${key}`)
    return id
}

// PageFormSwitch 0601a9bb reads HeroID as female|male. The 1.0 export has no
// such table, so its only form is the configured protagonist.
function formCatalogue(tables) {
    if (forms.has(tables)) return forms.get(tables)
    const base = { 1: mainHeroConfigId(tables, 1), 2: mainHeroConfigId(tables, 2) },
        bySex = { 1: [base[1]], 2: [base[2]] }
    if (tableExportManifest(tables)?.names.has('hero_transformation'))
        for (const row of tables.get('hero_transformation')) {
            const pair = String(row.HeroID).split('|').map(Number)
            ensure(
                pair.length === 2 && pair.every((id) => tables.find('hero', id)?.isUsable === 1),
                'Invalid protagonist form definition',
                ErrorCode.GameConfig,
            )
            for (const [sex, id] of [
                [2, pair[0]],
                [1, pair[1]],
            ])
                if (!bySex[sex].includes(id)) bySex[sex].push(id)
        }
    const result = { bySex, ids: new Set([...bySex[1], ...bySex[2]]) }
    forms.set(tables, result)
    return result
}
export const mainHeroFormIds = (tables) => formCatalogue(tables).ids

const formIds = (tables, state) =>
    formCatalogue(tables).bySex[Number(readDraftField(state.player, 'basic_info').sex) === 1 ? 1 : 2]

// The saved HT_MAIN row is the only record of the form in use.
export function mainHeroForms(tables, state) {
    const ids = formIds(tables, state),
        heroes = readDraftField(readDraftBranch(state.player, 'heros_info'), 'heros'),
        owned = heroes.filter((hero) => hero.type !== 2 && !hero.trail && ids.includes(hero.conf_id))
    return { owned, active: owned.find((hero) => hero.type === 1) }
}
export function mainHeroFormSnapshot(tables, state) {
    const { owned, active } = mainHeroForms(tables, state)
    return owned.length > 1 && active
        ? { form_guids: owned.map((hero) => hero.guid), active_guid: active.guid }
        : undefined
}

export function mainHeroFormSystemOpen(tables, state) {
    const system = tables.find('system_unlock', FORM_SYSTEM)
    // The saved bitmap follows at the end of the same request.
    return !!system && (preparedSystemAccess(tables, state, FORM_SYSTEM) || homeCondition(system.unlockCondi, state))
}
// LOCAL grant rule, see main-hero-form-policy.json. Usually nothing is missing.
export function missingMainHeroForms(tables, state) {
    const ids = formIds(tables, state)
    if (ids.length < 2) return []
    const { owned, active } = mainHeroForms(tables, state)
    if (!active || owned.length === ids.length || !mainHeroFormSystemOpen(tables, state)) return []
    return ids
        .filter((id) => !owned.some((hero) => hero.conf_id === id))
        .map((itemid) => ({ itemtype: 1, itemid, itemnum: 1 }))
}
// Forms are one character in level counts as well.
export function inactiveMainHeroForms(tables, state) {
    const { owned, active } = mainHeroForms(tables, state)
    return new Set(active ? owned.filter((hero) => hero !== active).map((hero) => hero.guid) : [])
}

// HeroStore registers its default GUID from HeroItemInfo.type == HT_MAIN (1).
// Both avatar variants are owned in this server; only the selected sex may set
// that cache, otherwise the last serialized variant would replace it.
export function repairMainHeroType(tables, state) {
    const selected =
            mainHeroForms(tables, state).active?.conf_id ??
            mainHeroConfigId(tables, readDraftField(state.player, 'basic_info').sex),
        avatarIds = mainHeroFormIds(tables),
        heroes = readDraftField(readDraftBranch(state.player, 'heros_info'), 'heros'),
        typeOf = (hero) =>
            hero.conf_id === selected ? 1 : avatarIds.has(hero.conf_id) || hero.type === 1 ? 0 : hero.type
    if (!heroes.some((hero) => hero.conf_id === selected)) throw Error('Configured protagonist is not owned')
    if (heroes.every((hero) => hero.type === typeOf(hero))) return false
    for (const hero of state.player.heros_info.heros) {
        const type = typeOf(hero)
        if (hero.type !== type) hero.type = type
    }
    return true
}
