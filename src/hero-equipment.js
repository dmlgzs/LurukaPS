import { heroTrialOrnaments } from './trial-equipment.js'
import { heroCombatConfig } from './hero-grade.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { pairs } from './battle.js'
import { readDraftField } from './dirty-rows.js'
import { ornamentBaseRows } from './ornament-values.js'
import { HERO_ACCESSORY_SLOT_COUNT } from './hero-accessory-slots.js'
import { ornamentEntryEffects, ornamentSkillLevelOne } from './ornament-entry-effects.js'

export function runeSkillPairs(text) {
    return new Map(
        String(text || '')
            .split('|')
            .filter(Boolean)
            .map((token) => {
                const [slot, level, ...extra] = token.split('#').map(Number)
                ensure(
                    !extra.length && Number.isInteger(slot) && slot >= 0 && Number.isInteger(level) && level > 0,
                    'Invalid rune skill bonus',
                    ErrorCode.GameConfig,
                )
                return [slot, level]
            }),
    )
}
const rankIndices = new WeakMap()
function ranksFor(tables, heroId) {
    let index = rankIndices.get(tables)
    if (!index) {
        index = new Map()
        for (const row of tables.get('talent_rank')) {
            if (!index.has(row.heroId)) index.set(row.heroId, [])
            index.get(row.heroId).push(row)
        }
        rankIndices.set(tables, index)
    }
    return index.get(heroId) ?? []
}
export function currentRunes(tables, hero) {
    const rank = ranksFor(tables, hero.conf_id).find((x) => x.rank === hero.hero_rank)
    ensure(rank, 'Hero talent rank unavailable', ErrorCode.HeroRankConfNotExist)
    const ids = String(rank.rankBreakthroughItem ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    ensure(
        ids.length && ids.every((id) => Number.isInteger(id) && id > 0),
        'Invalid hero rune configuration',
        ErrorCode.GameConfig,
    )
    return ids.map((id) => {
        const rune = tables.find('talent_rune', id)
        ensure(rune, 'Hero rune unavailable', ErrorCode.RuneBreakItemInvilid)
        return rune
    })
}
export function runeBonuses(tables, hero) {
    const attrs = new Map(),
        skills = new Map()
    const ranks = ranksFor(tables, hero.conf_id).filter((x) => x.rank <= hero.hero_rank)
    for (const rank of ranks) {
        // L_HeroManager.getHeroStarGiftByHeroIdAndRank includes each completed
        // rank's flat attributes as well as its runes; current rank is pending.
        if (rank.rank < hero.hero_rank)
            for (const [id, n] of pairs(rank.attribute)) attrs.set(id, (attrs.get(id) ?? 0) + n)
        const ids = String(rank.rankBreakthroughItem).split('|').map(Number)
        for (let slot = 0; slot < ids.length; slot++) {
            if (rank.rank === hero.hero_rank && !hero.rune_ids?.[slot]) continue
            const rune = tables.find('talent_rune', ids[slot])
            ensure(rune, 'Hero rune unavailable', ErrorCode.RuneBreakItemInvilid)
            for (const [id, n] of pairs(rune.runeAttribute)) attrs.set(id, (attrs.get(id) ?? 0) + n)
            for (const [slot, n] of runeSkillPairs(rune.runeSkill)) skills.set(slot, (skills.get(slot) ?? 0) + n)
        }
    }
    return { attrs, skills }
}
// In cultivation the 5988 and 10006 captures agree on base 1 plus runes,
// even when the interim template lists a uniform preview level of 8 or 11.
const cultivationHeroes = new WeakMap()
function cultivationTrial(tables, hero) {
    if (!hero.trail || hero.abyss || !hero.guid) return false
    const guid = BigInt(hero.guid)
    if (guid >> 56n !== 5n) return false
    let templates = cultivationHeroes.get(tables)
    if (!templates) {
        templates = new Set()
        for (const name of ['game_events_cul', 'game_events_cul_skill_tree'])
            for (const row of tables.get(name))
                if (row.herointerimid)
                    for (const id of row.herointerimid.split('|').map(Number)) if (id > 0) templates.add(id)
        cultivationHeroes.set(tables, templates)
    }
    return templates.has(Number((guid >> 32n) & 0xffffffn))
}
export function cultivationTrialLevels(tables, hero, bonuses) {
    if (!cultivationTrial(tables, hero)) return
    const system = heroCombatConfig(tables, hero)?.skillSystem
    if (!system) return
    bonuses ??= runeBonuses(tables, hero).skills
    return system.split('|').map((_, slot) => 1 + (bonuses.get(slot) ?? 0))
}
// Persistence and upgrade costs use base levels. Both the current HeroStore
// presentation and battle skills need the completed/current rune bonuses.
export function heroSystemSkillLevels(tables, hero, bonuses = runeBonuses(tables, hero).skills) {
    const trial = cultivationTrialLevels(tables, hero, bonuses)
    if (trial) return trial
    const count = String(heroCombatConfig(tables, hero)?.skillSystem ?? '')
            .split('|')
            .filter(Boolean).length,
        saved = hero.system_skill_levels ?? []
    return Array.from(
        { length: Math.max(count, saved.length) },
        (_, slot) => (saved[slot] ?? 1) + (bonuses.get(slot) ?? 0),
    )
}
function wornOrnaments(tables, state, hero) {
    const trial = heroTrialOrnaments(tables, hero)
    if (trial) return trial
    const worn = equippedOrnaments(state, hero)
    for (const item of worn) ensure(item, 'Equipped ornament missing', ErrorCode.OrnamentNotExist)
    return worn
}
// Undefined for one that is missing.
export function equippedOrnaments(state, hero) {
    const owned = readDraftField(state, 'ornaments'),
        wanted = (hero.oguid ?? []).filter(Boolean)
    if (!wanted.length) return []
    const index = equipmentIndex(owned)
    return wanted.map((guid) => {
        const item = index?.get(guid)
        return item?.wear_hero === hero.guid ? item : owned?.find((x) => x.guid === guid && x.wear_hero === hero.guid)
    })
}
// Battle modules follow the hero's forward binding. A one-sided legacy
// inventory link is never substituted for a missing slot.
export function equippedSoul(state, hero) {
    if (!hero.wguid) return
    const owned = readDraftField(state.player, 'soulessence_infos').soulessences
    const index = equipmentIndex(owned)
    return index ? index.get(hero.wguid) : owned.find((row) => row.guid === hero.wguid)
}

// A published list has immutable identities. A mutable request continues
// to see its own inventory edits and cannot publish them into the index.
const equipmentIndices = new WeakMap()
function equipmentIndex(owned) {
    if (!Array.isArray(owned) || !Object.isFrozen(owned)) return
    let index = equipmentIndices.get(owned)
    if (!index) {
        index = new Map()
        for (const item of owned) if (!index.has(item.guid)) index.set(item.guid, item)
        equipmentIndices.set(owned, index)
    }
    return index
}
// 10006 module 2 has five equipment slots plus separate set and entry rows.
// A set's value-only skill is a source of attributes, never a second cast.
function activeSetSkills(tables, worn) {
    const counts = new Map()
    for (const item of worn) {
        const id = tables.find('accessory', item.id)?.setId
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const skills = new Set()
    for (const [id, count] of counts) {
        const row = tables.find('accessory_set', id)
        ensure(row, 'Ornament set unavailable', ErrorCode.OrnamentConfFail)
        for (const [required, skill] of pairs(row.skill)) if (count >= required) skills.add(skill)
    }
    return skills
}
const passive = (skill_id) => ({ skill_id, skill_lv: 1, skill_slot: 0, type: 0 })
function setEffects(tables, worn) {
    const attrs = new Map(),
        skills = []
    for (const skill of activeSetSkills(tables, worn)) {
        const kind = tables.find('skill', skill)?.skillType
        ensure(kind === 1 || kind === 2, 'Ornament set skill unavailable', ErrorCode.OrnamentConfFail)
        if (kind === 1) {
            skills.push(passive(skill))
            continue
        }
        const sub = ornamentSkillLevelOne(tables, skill)?.subSkillId
        const text = sub && tables.find('skillsub_attrup', sub)?.attributeList
        ensure(text, 'Ornament set attributes unavailable', ErrorCode.OrnamentConfFail)
        for (const [id, value] of pairs(text)) attrs.set(id, (attrs.get(id) ?? 0) + value)
    }
    return { attrs, skills }
}

export function ornamentParts(tables, state, hero) {
    const worn = wornOrnaments(tables, state, hero)
    if (!worn.length) return null
    const parts = new Map()
    for (const item of worn) {
        const cfg = tables.find('accessory', item.id)
        ensure(cfg, 'Ornament configuration unavailable', ErrorCode.OrnamentConfFail)
        const slot = cfg.type - 1
        ensure(
            Number.isInteger(slot) && slot >= 0 && slot < HERO_ACCESSORY_SLOT_COUNT,
            'Invalid ornament slot',
            ErrorCode.GameConfig,
        )
        let part = parts.get(slot)
        if (!part) parts.set(slot, (part = { attrs: new Map(), skills: [] }))
        const attrs = part.attrs
        const quality = item.quality ? tables.find('accessory_quality', item.quality)?.value : 0
        ensure(quality !== undefined, 'Ornament quality unavailable', ErrorCode.OrnamentConfFail)
        for (const row of ornamentBaseRows(tables, cfg, item.lv)) {
            const id = Number(String(row.battleInfo).split('|')[0])
            const value = Math.trunc(row.value * (1 + quality / 10000))
            attrs.set(id, (attrs.get(id) ?? 0) + value)
        }
        for (const row of item.infos ?? []) {
            // OrnamentSecondAttr.key is the attribute ID, val its actual roll.
            ensure(row.key > 0 && Number.isFinite(row.val), 'Invalid ornament sub attribute', ErrorCode.GameConfig)
            attrs.set(row.key, (attrs.get(row.key) ?? 0) + row.val)
        }
    }
    parts.set(6, setEffects(tables, worn))
    parts.set(7, ornamentEntryEffects(tables, worn))
    return parts
}
export function ornamentAttributes(tables, state, hero) {
    const attrs = new Map()
    for (const part of ornamentParts(tables, state, hero)?.values() ?? [])
        for (const [id, value] of part.attrs) attrs.set(id, (attrs.get(id) ?? 0) + value)
    return attrs
}

// Combat admission also recognizes the configured source of a value bonus.
export function ornamentSkills(tables, state, hero) {
    const worn = wornOrnaments(tables, state, hero)
    const skills = activeSetSkills(tables, worn)
    for (const skill of ornamentEntryEffects(tables, worn).skills) skills.add(skill.skill_id)
    return [...skills].map(passive)
}
