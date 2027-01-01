import { invalidateTrackedHeroes, observeAcceptedHeroVitals } from './medicine-state.js'
import { numericGeneAttributes } from './pet-gene-numeric.js'
import inheritancePolicy from '../configs/pet-hero-inheritance-local.json' with { type: 'json' }
import { equalData } from './plain-data.js'
import { petView } from './roster-draft.js'
import { actorSlotsFor, findActor, linkedPets } from './roster-index.js'
import { mountSpeedRates } from './mount-speed.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { isQueryDraft } from './query-draft.js'
import { requestStateWrite } from './request-writes.js'
import { geneStartupSkills } from './pet-dna-skills.js'
import { worldGeneSkills } from './pet-cooldown-fruit.js'
import { vehicleBattleAttributes } from './vehicles.js'
import { petSoulAttributes } from './pet-star-soul.js'
import { runeBonuses, heroSystemSkillLevels, ornamentParts, equippedOrnaments, equippedSoul } from './hero-equipment.js'
import { temporaryHeroes, temporaryPets, readFormationManager } from './trial-actors.js'
import { heroTrialSoulEssence } from './trial-equipment.js'
import { soulEssenceGrade } from './equipment.js'
import { soulSkillsAtGrade } from './skills.js'
import soulPolicy from '../configs/soul-profession-policy.json' with { type: 'json' }
import { petWorldSkills } from './pet-world-skills.js'
import { heroGradeEffects, heroCombatConfig } from './hero-grade.js'
import { soulEssenceValue, soulRankRows } from './soul-values.js'
import { petHandbookAttributes, preparePetHandbook } from './pet-handbook.js'
import { currentHeroAvailable } from './hero-compatibility.js'
import { actorTotemAttributes, homeTotemAttributes, isHomeTotemRecipient } from './home-totem.js'
import { gmBattleBoostModule, gmBattleBoosted, isGmBattleSubmodule } from './gm-session-battle.js'
import { sharedRow } from './shared-rows.js'
import { friendlyPetBattleInfo, friendlyPetSp, initialPetHp, rebaseFriendlyPetMax } from './friendly-pet-state.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { dungeonEntryCooldowns, primeTrialCooldowns } from './dungeon-entry-cooldowns.js'
import { combatFloatBase } from './npc-kibo-properties.js'
import { heroFavorAttributes } from './hero-favor-attributes.js'
import { specialAttributes, movementCostIds } from './battle-attribute-units.js'
export { specialAttributes }
const parsedPairs = new Map()
function parsePairs(value, clone) {
    // Cache private parsed values, never a mutable Map returned to callers.
    // Text keys naturally invalidate when a table/configuration value changes.
    if (!value) return new Map()
    const text = String(value),
        cached = parsedPairs.get(text)
    if (cached) return clone ? new Map(cached) : cached
    const result = new Map()
    for (const item of text.split('|')) {
        const [id, text, ...extra] = item.split('#')
        if (text === '') continue // Empty values are present in the extracted template tables.
        const key = Number(id),
            number = Number(text)
        if (extra.length || !Number.isInteger(key) || key <= 0 || text === undefined || !Number.isFinite(number))
            throw Error(`Invalid attribute pair ${item}`)
        result.set(key, number)
    }
    if (text.length <= 4096 && result.size <= 256) {
        if (parsedPairs.size === 512) parsedPairs.delete(parsedPairs.keys().next().value)
        parsedPairs.set(text, result)
        return clone ? new Map(result) : result
    }
    return result
}
export function pairs(value) {
    return parsePairs(value, true)
}
// Parsed template maps are private and keyed by their exact source text.
// Return a private copy before applying equipment, aptitude or other bonuses.
const products = new WeakMap()
export function templateProducts(base, factors) {
    return multiplyTemplates(parsePairs(base, false), parsePairs(factors, false))
}
function multiplyTemplates(a, b, borrow = false) {
    let byFactor = products.get(a)
    if (!byFactor) products.set(a, (byFactor = new WeakMap()))
    let result = byFactor.get(b)
    if (!result) {
        result = new Map()
        for (const [id, n] of a) if (b.has(id)) result.set(id, n * b.get(id))
        byFactor.set(b, result)
    }
    return borrow ? result : new Map(result)
}
// Scalar consumers cannot mutate the private cached Map.
export function pairValue(value, id) {
    return value ? parsePairs(value, false).get(id) : undefined
}
function requireRow(tables, name, id) {
    const r = tables.find(name, id)
    if (!r) throw Error(`Missing ${name} row ${id}`)
    return r
}
function wireAttributes(map) {
    const rows = []
    let last = -Infinity,
        ordered = true
    for (const [attr_id, n] of map) {
        const value = Math.trunc(n)
        if (!Number.isSafeInteger(value)) throw Error(`Attribute ${attr_id} exceeds exact numeric range`)
        rows.push({ attr_id, attr_val: String(value) })
        ordered &&= attr_id >= last
        last = attr_id
    }
    // Table rows are mostly written in identifier order already.
    return ordered ? rows : rows.sort((a, b) => a.attr_id - b.attr_id)
}
const clothingById = new WeakMap()
export function heroBattleConfig(tables, hero, config) {
    if (hero.hero_grade > 0) {
        const upgraded = (config ?? heroCombatConfig(tables, hero))?.gradeBattleInfo
        if (upgraded) return upgraded
    }
    const rows = tables.get('hero_clothing')
    let index = clothingById.get(rows)
    if (!index) {
        index = new Map()
        for (const row of rows) if (!index.has(row.clothingid)) index.set(row.clothingid, row)
        clothingById.set(rows, index)
    }
    const clothing = index.get(hero.hero_skin || hero.conf_id)
    return clothing && requireRow(tables, 'hero_battle_info', clothing.battleInfo)
}
function canonicalHeroSkillId(battleInfo, id) {
    return battleInfo && Math.floor(id / 100) === battleInfo.id
        ? Math.floor(battleInfo.id / 100) * 100 + (id % 100)
        : id
}
function heroSkills(
    tables,
    config,
    hero,
    grade = heroGradeEffects(hero),
    runeSkills = runeBonuses(tables, hero).skills,
) {
    const levels = heroSystemSkillLevels(tables, hero, runeSkills)
    const gradeSources = new Map([...grade.switches].map(([source, target]) => [target, source]))
    const battleInfo = heroBattleConfig(tables, hero, config)
    const selected = battleInfo || config
    const skills = new Map()
    const published = new Set()
    const system = String(config.skillSystem || '')
        .split('|')
        .map(Number)
    const add = (id, slot = 0) => {
        if (!id) return
        // 10006 module 0 lists executable skills. A level row alone may
        // describe a movement placeholder, and type 2 is not a cast skill.
        const definition = tables.find('skill', id)
        if (definition?.skillType !== 1) return
        published.add(id)
        // Keep the actual skin and cast slot. Non-upgradable combo, aerial
        // and backup skills use their parent's level in 10006.
        const canonical = canonicalHeroSkillId(battleInfo, id)
        const source = gradeSources.get(canonical) ?? canonical
        let index = system.indexOf(source)
        if (index < 0) {
            const parent = (source === id ? definition : tables.find('skill', source))?.parentSkill
            if (parent) index = system.indexOf(gradeSources.get(parent) ?? parent)
        }
        skills.set(`${slot}:${id}`, {
            skill_id: id,
            skill_lv: index < 0 ? 1 : (levels[index] ?? 1),
            skill_slot: slot,
            type: 0,
        })
    }
    add(selected.attackSkill, 1)
    for (const field of ['skillList', 'aerialSkillList'])
        for (const [slot, id] of parsePairs(selected[field], false)) add(id, slot)
    for (const field of ['passiveSkillList', 'backupSkillList'])
        for (const id of String(selected[field] || '')
            .split('|')
            .filter(Boolean)
            .map(Number))
            add(id)
    // Home skills belong to the selected clothing's battle info. The avatar
    // hero rows cross-reference the opposite sex's home skills in CBT3.
    for (const id of String(battleInfo?.homeSkillList || '')
        .split('|')
        .filter(Boolean)
        .map(Number))
        add(id)
    if (battleInfo)
        for (const id of published) {
            if (Math.floor(id / 100) !== battleInfo.id) continue
            const canonical = canonicalHeroSkillId(battleInfo, id)
            if (!published.has(canonical)) add(canonical)
        }
    return [...skills.values()]
}
export function heroPublishedSkills(tables, state, hero, grade = heroGradeEffects(hero)) {
    return hero.abyss
        ? heroModules(tables, state, hero).modules.flatMap((m) => m.sub_modules.flatMap((s) => s.skills?.skills ?? []))
        : heroSkills(tables, heroCombatConfig(tables, hero, requireRow(tables, 'hero', hero.conf_id)), hero, grade)
}
export function heroSkillSlotBindings(tables, state, hero) {
    const grade = heroGradeEffects(hero),
        skills = heroPublishedSkills(tables, state, hero, grade),
        published = new Set(skills.map((s) => s.skill_id)),
        battleInfo = heroBattleConfig(tables, hero),
        bindings = new Map()
    for (const skill of skills) {
        if (!(skill.skill_slot > 0)) continue
        const canonical = canonicalHeroSkillId(battleInfo, skill.skill_id),
            ids = new Set([skill.skill_id])
        if (published.has(canonical)) ids.add(canonical)
        for (const start of [...ids]) {
            let id = start
            const seen = new Set()
            while (grade.switches.has(id) && !seen.has(id)) {
                seen.add(id)
                id = grade.switches.get(id)
                ids.add(id)
            }
        }
        for (const id of ids) {
            if (!bindings.has(id)) bindings.set(id, new Set())
            bindings.get(id).add(skill.skill_slot)
        }
    }
    return bindings
}
// Only the equipped battle definition and the grade change the permanent
// cast-to-slot mapping. Never cache an actor, trained level or abyss snapshot.
const permanentSlots = new WeakMap()
function currentHeroBindings(tables, state, hero) {
    if (hero.abyss || hero.trail || hero.trial || hero.is_trial || hero.type === 2)
        return heroSkillSlotBindings(tables, state, hero)
    const battle = heroBattleConfig(tables, hero)
    if (!battle) return heroSkillSlotBindings(tables, state, hero)
    let layouts = permanentSlots.get(battle)
    if (!layouts) permanentSlots.set(battle, (layouts = new Map()))
    const grade = hero.hero_grade ?? 0
    if (!Number.isSafeInteger(grade)) return heroSkillSlotBindings(tables, state, hero)
    const key = hero.conf_id + ':' + grade
    let bindings = layouts.get(key)
    if (!bindings) {
        bindings = heroSkillSlotBindings(tables, state, hero)
        layouts.set(key, bindings)
    }
    return bindings
}

export function heroSkillSlots(tables, state, hero, skillId) {
    const slots = currentHeroBindings(tables, state, hero).get(skillId)
    return slots && new Set(slots)
}

// Cooldown replay only checks membership. Keep the mutable map private.
export function heroSkillFilter(tables, state, hero) {
    const bindings = currentHeroBindings(tables, state, hero)
    return { has: (skillId) => bindings.has(skillId) }
}

// Numeric attribute IDs in the module 5 profile are not cast bindings.
// Abyss actors retain their frozen modules.
export function petSkillSlotBindings(tables, state, pet, riding = false) {
    const skills = pet.abyss
            ? (state.abyssRun?.petAttrs?.[pet.guid]?.modules ?? []).flatMap((module) =>
                  module.sub_modules.flatMap((sub) => sub.skills?.skills ?? []),
              )
            : [...petWorldSkills(tables, pet, riding), ...worldGeneSkills(tables, pet, geneStartupSkills(tables, pet))],
        bindings = new Map()
    for (const skill of skills) {
        if (!(skill.skill_id > 0)) continue
        if (!bindings.has(skill.skill_id)) bindings.set(skill.skill_id, new Set())
        bindings.get(skill.skill_id).add(skill.skill_slot ?? 0)
    }
    return bindings
}

// Only the pure template product is shared. Both input strings participate
// in its identity; rune additions must precede truncation on a private Map.
const baseRows = new WeakMap()
function heroBaseRows(base, factors, runes, readOnly) {
    const borrow = readOnly && !runes.size
    const attributes = multiplyTemplates(base, factors, borrow)
    if (borrow && baseRows.has(attributes)) return baseRows.get(attributes)
    for (const [id, value] of runes)
        attributes.set(id, (attributes.get(id) ?? 0) + value * (specialAttributes.has(id) ? 10000 : 1))
    const rows = wireAttributes(attributes)
    if (borrow && rows.length <= 256) {
        for (const row of rows) Object.freeze(row)
        baseRows.set(attributes, Object.freeze(rows))
    }
    return rows
}
function carriedPet(state, hero) {
    if (hero.abyss) return null
    const trial = hero.trial_pet && hero.trial_pet !== '0'
    const id = trial ? hero.trial_pet : hero.pet_id
    if (!id || id === '0') return null
    const pet =
        trial || hero.trail
            ? (readDraftField(state, 'trialGroup')?.pets?.find((p) => p.guid === id) ??
              readDraftField(state, 'cultTrial')?.pets?.find((p) => p.guid === id) ??
              readDraftField(state, 'cultTrialPreparation')?.pets?.find((p) => p.guid === id))
            : findActor(petView(state) ?? [], id)
    return pet?.hero_id === hero.guid ? pet : null
}
const petFavorModules = new WeakMap()
const emptyPetFavor = sealed({ module_type: 11, sub_modules: [{ sub_module_id: 0, attrs: { attrs: [] } }] })
function petFavorModule(tables, pet) {
    if (!pet) return emptyPetFavor
    const row = tables.get('pet_favorability').find((r) => r.level === (pet.favor_lv || 1))
    ensure(row, 'Missing carried pet favor level', ErrorCode.GameConfig)
    const known = petFavorModules.get(row)
    if (known && known.source === row.levelEffectHero) return known.module
    const attrs = wireAttributes(parsePairs(row.levelEffectHero, false))
    const module = sealed({ module_type: 11, sub_modules: [{ sub_module_id: 0, attrs: { attrs } }] })
    petFavorModules.set(row, { source: row.levelEffectHero, module })
    return module
}
const equipmentSlots = [0, 1, 2, 3, 4, 6, 7]
const emptyEquipment = sealed(
    equipmentSlots.map((sub_module_id) => ({ sub_module_id, attrs: { attrs: [] }, skills: { skills: [] } })),
)
function equipmentModules(tables, state, hero, readOnly) {
    const parts = ornamentParts(tables, state, hero)
    if (!parts && readOnly) return emptyEquipment
    // Explicit empty rows replace old slot/bonus state when equipment is removed.
    return equipmentSlots.map((sub_module_id, i) => {
        const part = parts?.get(sub_module_id)
        if (!part && readOnly) return emptyEquipment[i]
        return {
            sub_module_id,
            attrs: { attrs: part ? wireAttributes(part.attrs) : [] },
            skills: { skills: part?.skills ?? [] },
        }
    })
}
export function heroModules(tables, state, hero, readOnlyBase = false, pet = carriedPet(state, hero)) {
    if (hero.abyss) {
        const data = state.abyssRun?.heroAttrs?.[hero.guid]
        if (!data) throw Error('Abyss hero attribute snapshot unavailable')
        return data
    }
    const config = heroCombatConfig(tables, hero, requireRow(tables, 'hero', hero.conf_id))
    const property = requireRow(tables, 'unit_property', config.propertyId)
    // CBT3 Lua selects template_hero by level; rank is not part of that lookup.
    const growth = requireRow(tables, 'template_hero', hero.hero_lv)
    const factors = parsePairs(requireRow(tables, 'template_value', property.baseAttributeId).baseAttribute, false)
    const base = parsePairs(requireRow(tables, 'template_value', growth.baseAttribute).baseAttribute, false)
    const runes = runeBonuses(tables, hero)
    if (config.favor === 1 && !hero.trail && !hero.trial && !hero.is_trial && hero.type !== 2)
        for (const [id, value] of heroFavorAttributes(tables, hero.conf_id, hero.favorability_lv))
            runes.attrs.set(id, (runes.attrs.get(id) ?? 0) + value)
    const attrs = heroBaseRows(base, factors, runes.attrs, readOnlyBase)
    const grade = heroGradeEffects(hero)
    const modules = [
        {
            module_type: 0,
            sub_modules: [
                {
                    sub_module_id: 0,
                    attrs: { attrs },
                    skills: { skills: heroSkills(tables, config, hero, grade, runes.skills) },
                },
            ],
        },
    ]
    const soul = hero.trail ? heroTrialSoulEssence(tables, hero) : equippedSoul(state, hero)
    const soulAttributes = new Map(),
        soulSkills = []
    if (soul) {
        const cfg = requireRow(tables, 'soulessence', soul.id)
        const value = soulEssenceValue(tables, cfg, soul.lv)
        if (!value) throw Error(`Missing soul essence attributes ${soul.id}:${soul.lv}`)
        const rank = soulRankRows(tables, soul.id).find((r) => r.rank === soul.rank)
        if (!rank) throw Error(`Missing soul essence rank ${soul.id}:${soul.rank}`)
        for (const field of [value.baseAttribute, rank.rankUpAttributeAll])
            for (const [id, n] of pairs(field))
                soulAttributes.set(id, (soulAttributes.get(id) || 0) + n * (specialAttributes.has(id) ? 10000 : 1))
        const allowExclusive =
            !soulPolicy.requireMatchingProfessionForExclusiveSkill ||
            cfg.validProfession === 0 ||
            cfg.validProfession === config.position
        soulSkills.push(...soulSkillsAtGrade(tables, soul.id, soulEssenceGrade(soul), allowExclusive))
    }
    // Always replace submodule zero, including after unequip, to clear cached client bonuses.
    modules.push({
        module_type: 1,
        sub_modules: [
            { sub_module_id: 0, attrs: { attrs: wireAttributes(soulAttributes) }, skills: { skills: soulSkills } },
        ],
    })
    modules.push({ module_type: 2, sub_modules: equipmentModules(tables, state, hero, readOnlyBase) })
    modules.push({
        // CBT3 HeroAttrModuleType.HamtHeroGrade = 10 (dump.cs).
        module_type: 10,
        sub_modules: [
            {
                sub_module_id: 0,
                attrs: {
                    attrs: wireAttributes(
                        new Map(
                            [...grade.attrs].map(([id, value]) => [
                                id,
                                value * (specialAttributes.has(id) ? 10000 : 1),
                            ]),
                        ),
                    ),
                },
                skills: { skills: grade.skills },
            },
        ],
    })
    modules.push(petFavorModule(tables, pet))
    modules.push(totemModule(tables, state, hero, 'hero'))
    modules.push(gmBattleBoostModule(tables, state, hero, 'hero'))
    return { hero_guid: hero.guid, hero_conf_id: hero.conf_id, type: hero.trail ? 5 : 1, modules }
}
// An equipped pet can level its favor without replacing the sealed hero.
const heroAttributes = new WeakMap()
export function sharedHeroModules(tables, state, hero) {
    const pet = carriedPet(state, hero)
    const calculate = () => heroModules(tables, state, hero, true, pet)
    if (!Object.isFrozen(hero) || hero.abyss || hero.trail) return calculate()
    if (gmBattleBoosted(tables, readDraftField(state.player, 'basic_info').id)) return calculate()
    const worn = equippedOrnaments(state, hero)
    if (worn.includes(undefined)) return calculate()
    const soul = equippedSoul(state, hero),
        equipment = soul ? [soul, ...worn] : worn,
        totem = [...actorTotemAttributes(tables, state, hero, 'hero')].join(),
        favor = petFavorModule(tables, pet),
        known = heroAttributes.get(hero)
    if (
        known?.tables === tables &&
        known.favor === favor &&
        known.totem === totem &&
        known.equipment.length === equipment.length &&
        known.equipment.every((item, slot) => item === equipment[slot] || equalData(item, equipment[slot]))
    )
        return known.info
    // A request's own copy of an item may be edited again after this.
    if (!equipment.every(Object.isFrozen)) return calculate()
    const info = sealed(calculate())
    heroAttributes.set(hero, { tables, totem, equipment, favor, info })
    return info
}
function sealed(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const item of Object.values(value)) sealed(item)
        Object.freeze(value)
    }
    return value
}
// Reading the roster must not copy it into the request.
function heroRoster(state) {
    return readDraftField(readDraftBranch(state.player, 'heros_info'), 'heros')
}
function totemModule(tables, state, actor, kind, slot) {
    return {
        module_type: 12,
        sub_modules: [
            {
                sub_module_id: 0,
                attrs: {
                    attrs: wireAttributes(
                        new Map(
                            [...actorTotemAttributes(tables, state, actor, kind, slot)].map(([id, value]) => [
                                id,
                                value * (specialAttributes.has(id) ? 10000 : 1),
                            ]),
                        ),
                    ),
                },
                skills: { skills: [] },
            },
        ],
    }
}
// HeroUtility.PackAttrInfoValue divides SpecialAttList values by 10000.
// Attribute modules retain fixed-point values; battle HP uses whole points.
export function battleAttributeTotals(info, strict = false) {
    const attrs = new Map()
    for (const module of info.modules)
        for (const sub of module.sub_modules)
            for (const attr of sub.attrs.attrs) {
                const current = attrs.get(attr.attr_id)
                attrs.set(attr.attr_id, (strict ? (current ?? 0) : current || 0) + Number(attr.attr_val))
            }
    return attrs
}
export function heroBattleLimits(info, attrs = battleAttributeTotals(info)) {
    // AliveData truncates the summed MAXHP base before applying 1005/2005.
    // AliveProperty truncates the float32 result again on the final read.
    const base = Math.trunc(Math.fround(Math.fround(attrs.get(5) ?? 0) / 10000)),
        percent = Math.fround(attrs.get(1005) ?? 0) / 10000,
        hp = Math.trunc(combatFloatBase(base, percent, attrs.get(2005) ?? 0)),
        sp = Math.floor(attrs.get(6) || 0)
    if (
        !Number.isSafeInteger(hp) ||
        hp <= 0 ||
        hp > 0xffffffff ||
        !Number.isSafeInteger(sp) ||
        sp < 0 ||
        sp > 0xffffffff
    )
        throw Error(`Invalid battle limits for ${info.hero_conf_id}`)
    return { hp, sp }
}
// FO31 copies keep their own HP across reconnects. Their permanent
// counterparts' world recovery records must never supply these vitals.
export function abyssPetHealth(c, id) {
    const run = c.state.abyssRun
    if (!run || run.map_id !== c.state.world.map_id || !run.petAttrs[id]) return null
    const max = heroBattleLimits(run.petAttrs[id]).hp
    return { run, max, hp: run.pet_hp?.[id] ?? max }
}
export function abyssPetVitals(c, id, reason = 0) {
    const saved = abyssPetHealth(c, id)
    if (!saved) return null
    const hp = saved.hp
    return { uuid: id, hp, sp: friendlyPetSp(c.state, id), alive_state: hp > 0 ? 0 : 1, reason }
}
export function refreshBattleState(tables, state, readOnlyBase = false, actorIds = null) {
    const roster = heroRoster(state),
        oldInfos = readDraftField(readDraftBranch(state.player, 'heros_info'), 'battle_infos') || []
    const heros = [...roster, ...temporaryHeroes(state)]
        .filter((hero) => actorIds === null || actorIds.has(hero.guid))
        .filter((hero) => currentHeroAvailable(tables, hero))
        .map((hero) => (readOnlyBase ? sharedHeroModules : heroModules)(tables, state, hero))
    const previous = new Map(oldInfos.map((x) => [x.hero_id, x]))
    const oldTracked = readDraftField(state, 'medicine')?.tracked
    const suspended = actorIds
        ? []
        : oldInfos.filter((row) =>
              roster.some((hero) => hero.guid === row.hero_id && !currentHeroAvailable(tables, hero)),
          )
    if (suspended.length) {
        state.compatibilityDiagnostics ??= {}
        state.compatibilityDiagnostics.suspendedHeroBattleInfos = suspended
    }
    const refreshed = heros.map((h) => {
        const { hp: maxhp, sp: maxsp } = heroBattleLimits(h)
        const old = previous.get(h.hero_guid)
        const oldHp =
            old && !state.battleHpUnitsVersion && old.hp > maxhp ? Math.max(1, Math.floor(old.hp / 10000)) : old?.hp
        const hp = old ? Math.min(oldHp, maxhp) : maxhp,
            sp = old ? Math.min(old.sp, maxsp) : maxsp
        const result = {
            ...old,
            hero_id: h.hero_guid,
            hp,
            sp,
            alive_state: hp > 0 ? 0 : old?.alive_state === 2 ? 2 : 1,
            ...(old && Object.hasOwn(old, 'rescue_val') ? { rescue_val: hp > 0 ? 0 : old.rescue_val } : {}),
        }
        // Repair the old retry helper's unsupported GroupHero field. Killer
        // data belongs in the entity/ObjBattleInfo stream,not the player DTO.
        delete result.final_blow_guid
        const keys = Object.keys(result)
        return actorIds !== null &&
            old &&
            keys.length === Object.keys(old).length &&
            keys.every((key) => Object.is(result[key], old[key]))
            ? old
            : result
    })
    const updates = new Map(refreshed.map((row) => [row.hero_id, row])),
        next = actorIds ? oldInfos.map((row) => updates.get(row.hero_id) ?? row) : refreshed
    if (actorIds) for (const row of refreshed) if (!previous.has(row.hero_id)) next.push(row)
    if (actorIds === null || next.length !== oldInfos.length || next.some((row, index) => row !== oldInfos[index])) {
        const info = state.player.heros_info
        if (isQueryDraft(info)) info.battle_infos = next
        else state.player.heros_info = { ...info, battle_infos: next }
        requestStateWrite(state, 'player.heros_info.battle_infos')
    }
    if (state.battleHpUnitsVersion !== 1) {
        state.battleHpUnitsVersion = 1
        requestStateWrite(state, 'battleHpUnitsVersion')
    }
    if (oldTracked) {
        const rows = new Map(next.map((row) => [row.hero_id, row]))
        for (const id of Object.keys(oldTracked)) {
            if (actorIds && !actorIds.has(id)) continue
            const row = rows.get(id),
                tracked = state.medicine?.tracked?.[id]
            if (!tracked) continue
            if (!row || row.hp !== tracked.hp || row.alive_state !== tracked.aliveState) {
                invalidateTrackedHeroes(state, [id], row ? 'battle-state-repair' : 'battle-state-remove')
                requestStateWrite(state, 'medicine')
            }
        }
    }
    return heros
}
export function syncBattle(
    c,
    {
        actorIds = null,
        heroSyncReason = 1,
        petSyncReason = 1,
        publishDungeonScene = null,
        newTrialActors = null,
        refreshActorIds = null,
        geneReplacement = null,
        growthPets = null,
        unchangedBoxedPets = null,
        loginPetVitals = null,
        restorePetVitals = null,
    } = {},
) {
    // Current10006 updates actors by GUID (BattleParser06014062), not by
    // replacing the whole roster. Local formation changes can publish only
    // their actors; omitted options retain complete login/recovery snapshots.
    const selected = (id) => actorIds === null || actorIds.has(id)
    preparePetHandbook(c.tables, c.state)
    if (c.state.combat) {
        delete c.state.combat.energyActorKey
        delete c.state.combat.energySpecs
    }
    // The publisher only reads base rows. Reuse the existing immutable
    // template product; actor-specific modules and rune additions remain private.
    const heros = refreshBattleState(c.tables, c.state, true, refreshActorIds)
    // A party snapshot needs only the named pets. Keep permanent roster
    // order and original positions for totem ownership, then trial actors.
    const owned = growthPets ?? petView(c.state)
    const slots = !growthPets && actorIds && actorIds.size < owned.length ? actorSlotsFor(owned, actorIds) : null
    const roster = growthPets ?? [...(slots ? slots.map((slot) => owned[slot]) : owned), ...temporaryPets(c.state)]
    const shared = publishDungeonScene || growthPets || loginPetVitals ? undefined : sharedPetSource(c, heros),
        pets = []
    for (const [index, pet] of roster.entries()) {
        const slot = slots ? (slots[index] ?? owned.length + index - slots.length) : index
        if (!selected(pet.guid) || !c.tables.find('template_value', pet.config_id)) continue
        // Only the shared (non-GM) path can omit a known boxed actor.
        // Retain all actors whose vitals may require a max-HP refresh.
        if (shared && unchangedBoxedPets?.has(pet.guid) && !c.state.combat?.friendlyPets?.[pet.guid]) continue
        if (geneReplacement?.guid === pet.guid) {
            // Build once. Both 10006 packets must carry exactly the same
            // new skills and attributes, including any remaining duplicates.
            const actor = petModules(c.tables, c.state, pet, heros, slot)
            const gene = actor.modules.find((m) => m.module_type === 5)
            ensure(gene, 'Missing pet gene attribute module', ErrorCode.GameConfig)
            geneReplacement.prime({ heros: [{ ...actor, modules: [gene] }] })
            pets.push(actor)
        } else pets.push(shared?.(pet, slot) ?? petModules(c.tables, c.state, pet, heros, slot))
    }
    const upgraded = c.petGrowth?.leveled ? c.petGrowth.guid : null
    let petLifeChanged = false
    for (const pet of pets) {
        const uid = pet.hero_guid
        const previous = c.state.combat?.friendlyPets?.[uid]
        if (!previous && (!loginPetVitals || pet.type !== 2)) continue
        const limits = heroBattleLimits(pet),
            maxHp = limits.hp
        restorePetVitals?.(pet, limits)
        if (previous) {
            rebaseFriendlyPetMax(c.state, uid, maxHp, uid === upgraded)
            if (c.state.combat.friendlyPets[uid] !== previous) {
                petLifeChanged = true
                requestStateWrite(c.state, 'combat.friendlyPets')
            }
        }
        if (loginPetVitals && pet.type === 2) {
            const battle = c.state.combat?.map_id === c.state.world.map_id ? c.state.combat : null
            const hp = battle?.friendlyPets?.[uid]?.hp ?? initialPetHp(battle?.entities?.[uid], maxHp)
            loginPetVitals.set(uid, { uid, hp, sp: friendlyPetSp(c.state, uid) })
        }
    }
    const attributes = [
        ...heros,
        ...pets,
        ...(refreshActorIds ? [] : vehicleBattleAttributes(c.tables, c.state)),
    ].filter((actor) => selected(actor.hero_guid))
    if (newTrialActors) primeTrialCooldowns(c, attributes, newTrialActors)
    c.push('CSProtoHeroAttrInfoSync', {
        heros: attributes.map((actor) => (heros.includes(actor) && sharedAttributes(c.protocol, actor)) || actor),
    })
    // A numerical gene replacement alone isn't a vitals refresh. In
    // particular don't overwrite a summoned pet's SP with the default 0.
    if (!petLifeChanged && (geneReplacement?.isolated || (growthPets && !c.petGrowth))) return
    if (growthPets) {
        // Only publish recorded vitals, including for unbound pets. A
        // handbook bonus must not zero the SP of an unrelated actor.
        const infos = growthPets
            .map((p) => friendlyPetBattleInfo(c.state, p.guid, p.guid === upgraded ? 0 : petSyncReason))
            .filter(Boolean)
        if (infos.length) c.push('CSProtoObjBattleInfoSync', { infos })
        return
    }
    const active = readFormationManager(c.state),
        formation = active?.groups.find((entry) => entry.id === active.cur_group),
        heroIds = new Set((formation?.heros ?? []).map((entry) => entry.hero_id).filter((id) => id && id !== '0'))
    const infos = [
        ...readDraftField(c.state.player, 'heros_info')
            .battle_infos.filter((h) => selected(h.hero_id))
            .map((h) => ({
                uuid: h.hero_id,
                hp: h.hp,
                sp: h.sp,
                alive_state: h.alive_state,
                ...(Object.hasOwn(h, 'rescue_val') ? { rescue_val: h.rescue_val } : {}),
                reason: heroSyncReason,
            })),
        ...roster
            .filter(
                (pet) =>
                    selected(pet.guid) &&
                    (heroIds.has(pet.hero_id) ||
                        (pet.guid === upgraded &&
                            c.state.combat?.map_id === c.state.world.map_id &&
                            c.state.combat?.friendlyPets?.[pet.guid])),
            )
            .map(
                (pet) =>
                    (pet.abyss
                        ? abyssPetVitals(c, pet.guid, petSyncReason)
                        : friendlyPetBattleInfo(c.state, pet.guid, pet.guid === upgraded ? 0 : petSyncReason)) ?? {
                        uuid: pet.guid,
                        ...(loginPetVitals?.has(pet.guid) && { hp: loginPetVitals.get(pet.guid).hp }),
                        sp: friendlyPetSp(c.state, pet.guid),
                        reason: petSyncReason,
                    },
            ),
    ].filter((actor) => selected(actor.uuid))
    if (publishDungeonScene) {
        const cooldowns = dungeonEntryCooldowns(c, attributes),
            byGuid = new Map(cooldowns.map((row) => [row.guid, row])),
            infoByGuid = new Map(infos.map((row) => [row.uuid, row]))
        // Current official entry snapshots prime each actor before CutWorld,
        // then publish the destination cooldowns and dungeon-reason vitals.
        for (const guid of actorIds ?? infoByGuid.keys()) {
            const info = infoByGuid.get(guid)
            ensure(info, 'Dungeon entry actor vitals are unavailable', ErrorCode.GameConfig)
            if (byGuid.has(info.uuid)) c.push('CSProtoSkillChgNtf', byGuid.get(info.uuid))
            c.push('CSProtoObjBattleInfoSync', { infos: [{ ...info, reason: 0 }] })
        }
        // Current official9514 entry primes HeroManager's profile path after
        // per-actor vitals and before CutWorld.10006 only supplies attributes;
        // it cannot replace the selected HeroItemInfo records used on rebuild.
        c.push('CSProtoSyncPlayerData', {
            heros_info: {
                heros: [...heroRoster(c.state), ...temporaryHeroes(c.state)].filter((hero) => selected(hero.guid)),
                battle_infos: c.state.player.heros_info.battle_infos.filter((hero) => selected(hero.hero_id)),
            },
        })
        publishDungeonScene()
        for (const row of cooldowns) c.push('CSProtoSkillChgNtf', row)
    }
    // The original party is suspended only on the destination HUD. Never
    // write the projected values back to profiles, pet state or the exit snapshot.
    const run = c.state.storyCampaign
    const suspended = run?.map_id === c.state.world.map_id && run?.return_party?.suspended_energy_ids
    if (suspended?.length) {
        for (const [index, row] of infos.entries()) if (suspended.includes(row.uuid)) infos[index] = { ...row, sp: 0 }
        if (loginPetVitals)
            for (const id of suspended) {
                const info = loginPetVitals.get(id)
                if (info) info.sp = 0
            }
    }
    c.push('CSProtoObjBattleInfoSync', { infos })
}

// Only the owner and pets inheriting that owner's attributes can change.
// Callers retain the full snapshot on a simultaneous global-source change.
export function syncHeroGrowthBattle(c) {
    const { owners, attributesChanged, skillsOnly, reassignedPets } = c.heroGrowth
    if (!attributesChanged) return
    const actorIds = new Set(owners)
    // A detached pet no longer appears in linkedPets. Its inherited module
    // must be cleared on the client in the same transaction as the owner.
    if (reassignedPets) for (const guid of reassignedPets) actorIds.add(guid)
    if (!skillsOnly) {
        for (const pet of linkedPets(petView(c.state))) if (owners.has(pet.hero_id)) actorIds.add(pet.guid)
        for (const pet of temporaryPets(c.state)) if (owners.has(pet.hero_id)) actorIds.add(pet.guid)
    }
    syncBattle(c, { actorIds, refreshActorIds: actorIds })
}

// Both command paths must follow the hero's slot as well as the inventory
// link. A stale reverse link cannot hide a broken equipped slot on one path.
export function ornamentActorScope(state, items) {
    const changed = new Set(),
        linked = new Set()
    for (const item of items) {
        if (!item) continue
        changed.add(item.guid)
        if (item.wear_hero && item.wear_hero !== '0') linked.add(item.wear_hero)
    }
    const owners = new Set()
    for (const hero of heroRoster(state)) {
        if (linked.has(hero.guid) || hero.oguid?.some((id) => changed.has(id))) owners.add(hero.guid)
    }
    const actorIds = new Set(owners)
    if (owners.size) for (const pet of linkedPets(petView(state))) if (owners.has(pet.hero_id)) actorIds.add(pet.guid)
    return { owners, actorIds }
}

// Equipment does not change ownerless warehouse-pet attributes. A transaction
// without a stable global-source baseline retains the complete rebuild.
export function syncEquipmentBattle(c, item) {
    if (c.deferEquipmentSync) return
    const state = c.state,
        before = c.equipmentAttributeSources
    if (!before) return syncBattle(c)
    preparePetHandbook(c.tables, state)
    if (
        before.home !== (state.homeRevision ?? 0) ||
        before.pet !== (state.petRevision ?? 0) ||
        before.vehicle !== (state.vehicleRevision ?? 0) ||
        before.map !== state.world.map_id ||
        before.handbook !== readDraftField(state, 'petHandbookBonuses')
    )
        return syncBattle(c)
    if (
        item &&
        state.battleHpUnitsVersion === 1 &&
        !state.sharedTeamRun &&
        !state.trialGroup &&
        !state.abyssRun &&
        !state.cultTrial &&
        !state.npcArenaTrialTrainer &&
        !readDraftField(state, 'combat')?.npcDuel
    ) {
        const { actorIds } = ornamentActorScope(state, [item])
        if (actorIds.size) syncBattle(c, { actorIds, refreshActorIds: actorIds })
        return
    }
    const heroes = [...heroRoster(state), ...temporaryHeroes(state)],
        heroIds = new Set(heroes.map((hero) => hero.guid)),
        actorIds = new Set(heroIds),
        friendly = readDraftField(readDraftField(state, 'combat'), 'friendlyPets')
    for (const id of Object.keys(friendly ?? {})) actorIds.add(id)
    for (const pet of temporaryPets(state)) actorIds.add(pet.guid)
    const manager = readFormationManager(state),
        group = manager?.groups.find((r) => r.id === manager.cur_group)
    for (const slot of group?.heros ?? []) if (slot.pet_id) actorIds.add(slot.pet_id)
    if (state.world.mount) actorIds.add(state.world.mount)
    // Permanent warehouse pets without an owner cannot inherit equipment stats.
    // Retain all heroes and special/live pets, so vitals and trial paths keep
    // their original normalization and validation. Global source edits fall back.
    for (const pet of petView(state))
        if (heroIds.has(pet.hero_id) || pet.type === 2 || pet.abyss) actorIds.add(pet.guid)
    return syncBattle(c, { actorIds })
}

// Official current9510/9610 entry uses dungeon-reason10009 for the admitted
// team. Fresh-entry cooldown clearing is a separate user-approved LOCAL rule;
// ordinary syncBattle callers never implicitly reset cooldowns.
export function syncDungeonEntryBattle(c, publishDungeonScene) {
    const manager = readFormationManager(c.state),
        group = manager?.groups.find((entry) => entry.id === manager.cur_group)
    ensure(group?.heros.length, 'Dungeon entry formation is unavailable', ErrorCode.GameConfig)
    ensure(typeof publishDungeonScene === 'function', 'Dungeon scene publisher is unavailable', ErrorCode.GameConfig)
    const actorIds = new Set(
        group.heros.flatMap((slot) => [slot.hero_id, slot.pet_id]).filter((id) => id && id !== '0'),
    )
    syncBattle(c, { actorIds, heroSyncReason: 4, petSyncReason: 0, publishDungeonScene })
}

// Official9503 returns prime the restored party before CutWorld. In particular,
// a cultivation trial's copied actors must not supply the world's cached stats.
export function syncDungeonReturnBattle(c, publishWorld) {
    ensure(typeof publishWorld === 'function', 'Return scene publisher is unavailable', ErrorCode.GameConfig)
    if (c.state.sharedTeamRun) {
        // Shared departure has its own atomic publication contract.
        publishWorld()
        syncBattle(c)
        return
    }
    const manager = readFormationManager(c.state),
        group = manager?.groups.find((row) => row.id === manager.cur_group)
    ensure(group?.heros.length, 'Return formation is unavailable', ErrorCode.GameConfig)
    const actorIds = new Set(group.heros.flatMap((s) => [s.hero_id, s.pet_id]).filter((id) => id && id !== '0'))
    syncBattle(c, { actorIds, heroSyncReason: 0, petSyncReason: 0 })
    c.push('CSProtoSyncPlayerData', {
        heros_info: {
            heros: [...heroRoster(c.state), ...temporaryHeroes(c.state)].filter((h) => actorIds.has(h.guid)),
            battle_infos: c.state.player.heros_info.battle_infos.filter((h) => actorIds.has(h.hero_id)),
        },
    })
    publishWorld()
}

const inheritanceCatalogs = new WeakMap()
function inheritanceCatalog(tables) {
    const rows = tables.get('battle_info')
    const previous = inheritanceCatalogs.get(rows)
    if (previous) return previous
    const info = new Map(rows.map((r) => [r.attrVal, r]))
    const groups = new Map()
    for (const row of info.values())
        if (row.attrGroup) {
            const [id, index] = row.attrGroup.split('|').map(Number)
            if (!groups.has(id)) groups.set(id, [])
            groups.get(id)[index - 1] = row.attrVal
        }
    // Resolve by member ID so an EXTRA row is never inherited a second time
    // as a standalone attribute after its primary group was processed.
    const byMember = new Map()
    for (const members of groups.values()) for (const id of members) if (id !== undefined) byMember.set(id, members)
    const movementCosts = movementCostIds(rows)
    const catalog = { info, groups: byMember, movementCosts }
    inheritanceCatalogs.set(rows, catalog)
    return catalog
}
function sharedAttributes(protocol, actor) {
    return sharedRow(protocol, 'CSProtoHeroAttrInfoSync', actor, '', () => actor, { hero_guid: actor.hero_guid })
}
// The attributes of a pet without an owner depend on its own row, the handbook
// and the home totems only. Those of the many unchanged ones are sent again as
// they were encoded. Undefined for a pet that has to be calculated.
function sharedPetSource(c, heroes) {
    const { tables, state, protocol } = c
    if (!protocol || gmBattleBoosted(tables, readDraftField(state.player, 'basic_info').id)) return
    const mounted = readDraftBranch(state, 'world')?.mount,
        owners = new Set(heroes.map((hero) => hero.hero_guid)),
        friendly = readDraftField(state.combat, 'friendlyPets') ?? {},
        sources = JSON.stringify([
            readDraftField(state, 'petHandbookBonuses') ?? null,
            [...homeTotemAttributes(tables, state)],
        ])
    return (pet, slot) => {
        if (pet.guid === mounted || pet.abyss || owners.has(pet.hero_id) || friendly[pet.guid]) return
        const totem = isHomeTotemRecipient(state, pet, 'pet', slot)
        return sharedRow(
            protocol,
            'CSProtoHeroAttrInfoSync',
            pet,
            Number(totem) + sources,
            () => petModules(tables, state, pet, [], slot),
            { hero_guid: pet.guid },
        )
    }
}
// The first scene change after a login lists every actor. A login works on its
// own copy, whose rows cannot keep what they were encoded as, so this writes
// those of the saved state, a few at a time. Returns where to go on.
export function prepareActorAttributes(c, from) {
    const { tables, state, protocol } = c,
        heroes = [...heroRoster(state), ...temporaryHeroes(state)].filter((hero) => currentHeroAvailable(tables, hero)),
        pets = [...petView(state), ...temporaryPets(state)],
        prepare = sharedPetSource(
            c,
            heroes.map((hero) => ({ hero_guid: hero.guid })),
        )
    if (!prepare || pets.some((pet) => !Object.isFrozen(pet))) return
    const count = heroes.length + pets.length
    for (let i = from; i < count; i++) {
        if (i === from + 24) return i
        const pet = pets[i - heroes.length]
        if (!pet) sharedAttributes(protocol, sharedHeroModules(tables, state, heroes[i]))
        else if (tables.find('template_value', pet.config_id)) prepare(pet, i - heroes.length)
    }
}
// Current 10006 separates speed for both owned and customized trial pets.
// Riding bonuses are transient and never change the saved individual speed.
function petSpeedModule(tables, pet, base, rates) {
    if (!(base > 0) || (pet.type === 2 && !pet.customized_id) || pet.trial || pet.trail || pet.is_trial) return
    const mount = tables.find('mount', pet.config_id)
    const speed = Number.isSafeInteger(pet.speed) && pet.speed > 0 ? pet.speed : 10000
    // LOCAL wire precision inferred from 500072 and 500297. Compute sprint
    // from the unrounded product, never from the truncated walking speed.
    const product = base * speed
    const walk = mount ? Math.trunc(product * Math.fround(1 / 10000) * (rates ? rates.walk / 100000000 : 1)) : base
    const sprint = mount
        ? Math.trunc(((product * mount.fast_move_speed) / 100000000) * (rates ? rates.sprint / 100000000 : 1))
        : base
    ensure(
        Number.isSafeInteger(walk) && walk > 0 && Number.isSafeInteger(sprint) && sprint > 0,
        'Invalid pet movement attributes',
        ErrorCode.GameConfig,
    )
    return {
        module_type: 6,
        sub_modules: [
            {
                sub_module_id: 0,
                attrs: {
                    attrs: [
                        { attr_id: 35, attr_val: String(walk) },
                        { attr_id: 36, attr_val: String(sprint) },
                    ],
                },
                skills: { skills: [] },
            },
        ],
    }
}
// 9117 constructs a fresh mount. Only module 6 is needed before its callback.
export function publishMountSpeed(c, pet, restore = false) {
    if (!pet || pet.type !== 1 || pet.abyss || !c.tables.find('mount', pet.config_id)) return
    const rates = mountSpeedRates(c.tables, c.state, pet)
    if (restore && !rates) return
    const base = pairValue(requireRow(c.tables, 'template_value', pet.config_id).baseAttribute, 35)
    const growth = pairValue(requireRow(c.tables, 'template_value', 5001000 + pet.lv).baseAttribute, 35)
    const speed = petSpeedModule(c.tables, pet, base * growth, restore ? undefined : rates)
    if (speed)
        c.pushBefore('CSProtoHeroAttrInfoSync', {
            heros: [{ hero_guid: pet.guid, hero_conf_id: pet.config_id, type: 2, modules: [speed] }],
        })
}
export function petModules(tables, state, pet, heroes, slot) {
    if (pet.abyss) {
        const data = state.abyssRun?.petAttrs?.[pet.guid]
        if (!data) throw Error('Abyss pet attribute snapshot unavailable')
        return data
    }
    const baseRow = requireRow(tables, 'template_value', pet.config_id)
    const growth = requireRow(tables, 'template_value', 5001000 + pet.lv)
    const factors = parsePairs(growth.baseAttribute, false)
    const attrs = multiplyTemplates(parsePairs(baseRow.baseAttribute, false), factors)
    const world = readDraftBranch(state, 'world')
    const rates = world?.status === 1 && world.mount === pet.guid ? mountSpeedRates(tables, state, pet) : undefined
    const speed = petSpeedModule(tables, pet, attrs.get(35), rates)
    if (speed) {
        attrs.delete(35)
        attrs.delete(36)
    }
    const hobby = pairs(requireRow(tables, 'pet_hobby', pet.feature || 1).baseAttribute)
    const { info, groups, movementCosts } = inheritanceCatalog(tables)
    // Module 4 carries the template's fractional movement costs in ten-thousandths.
    // This is independent of server debits for accepted 9120 actions.
    for (const id of movementCosts) {
        const cost = attrs.get(id)
        if (cost) attrs.set(id, Math.round(cost * 10000))
    }
    for (const row of tables.get('pet_learningenum')) {
        const id = row.attributeEnum,
            n = attrs.get(id) || 0
        const aptitude = (pet.comprehension || []).find((a) => a.attr_id === id)?.value ?? 100
        const value =
            info.get(id)?.isRatio === 1
                ? n + (hobby.get(id) || 0) + aptitude
                : (((n * (hobby.get(id) ?? 100)) / 100) * aptitude) / 100
        attrs.set(id, value)
    }
    for (const [id, amount] of petSoulAttributes(tables, pet))
        attrs.set(id, (attrs.get(id) ?? 0) + amount * (specialAttributes.has(id) ? 10000 : 1))
    const hero = heroes.find((h) => h.hero_guid === pet.hero_id)
    if (hero) {
        const favor = tables.get('pet_favorability').find((r) => r.level === (pet.favor_lv || 1))
        if (!favor) throw Error('Missing pet favor level')
        const heroAttrs = new Map()
        for (const m of hero.modules)
            // Never inherit the pet's own favor bonus back from the hero.
            if (m.module_type !== 11 && (m.module_type !== 12 || isHomeTotemRecipient(state, pet, 'pet', slot)))
                for (const s of m.sub_modules)
                    // Each owned actor gets its own exact GM addition. Do not
                    // inherit the hero's temporary bonus into its pet again.
                    if (!isGmBattleSubmodule(m, s))
                        for (const a of s.attrs.attrs)
                            heroAttrs.set(a.attr_id, (heroAttrs.get(a.attr_id) || 0) + Number(a.attr_val))
        const inheritance = tables.get('pet_attributeinheritance'),
            coefficient = favor.levelEffect / 10000
        for (const row of inheritance) {
            const ids = groups.get(row.attrVal)
            if (ids && ids[0] !== row.attrVal) continue
            const [id, percentId, extraId] = ids || [row.attrVal]
            const scale = specialAttributes.has(id) ? 10000 : 1
            // AttributeManager.GetHeroAttSplitValue uses float for the
            // unscaled base and floors the combined percentage + flat bonus.
            // PetHeroInheritProvider then floors each contribution separately.
            const rawBase = Math.fround((heroAttrs.get(id) ?? 0) / scale)
            // LOCAL: for inherited attack only, the server observations
            // match a whole base before applying the favor multiplier.
            const base = id === 1 && inheritancePolicy.floorAttackBase ? Math.floor(rawBase) : rawBase
            let value = Math.floor(Math.fround(base + row.adjustment) * coefficient)
            if (extraId) {
                const percent = Math.fround(Math.fround(base * (heroAttrs.get(percentId) ?? 0)) / 10000)
                const added = Math.floor(Math.fround(percent + (heroAttrs.get(extraId) ?? 0)))
                const adjustment = inheritance.find((x) => x.attrVal === extraId)?.adjustment ?? 0
                value += Math.floor((added + adjustment) * coefficient)
            }
            const inherited = value * (specialAttributes.has(row.petAttrVal) ? 10000 : 1)
            attrs.set(row.petAttrVal, (attrs.get(row.petAttrVal) || 0) + inherited)
        }
    }
    const handbook = petHandbookAttributes(tables, state, pet)
    const geneAttrs = numericGeneAttributes(tables, pet)
    const geneSkills = worldGeneSkills(
        tables,
        pet,
        geneStartupSkills(tables, pet, {
            includeNumeric: pet.type === 2 ? !!pet.customized_id : !pet.trial && !pet.trail && !pet.is_trial,
        }),
        geneAttrs,
    )
    return {
        hero_guid: pet.guid,
        hero_conf_id: pet.config_id,
        type: pet.type === 2 ? 9 : 2,
        modules: [
            {
                module_type: 4,
                sub_modules: [
                    {
                        sub_module_id: 0,
                        attrs: { attrs: wireAttributes(attrs) },
                        skills: { skills: petWorldSkills(tables, pet) },
                    },
                ],
            },
            {
                module_type: 5,
                sub_modules: [
                    {
                        sub_module_id: 0,
                        attrs: {
                            attrs: wireAttributes(
                                new Map(
                                    [...geneAttrs].map(([id, value]) => [
                                        id,
                                        value * (specialAttributes.has(id) ? 10000 : 1),
                                    ]),
                                ),
                            ),
                        },
                        skills: { skills: geneSkills },
                    },
                ],
            },
            ...(speed ? [speed] : []),
            totemModule(tables, state, pet, 'pet', slot),
            gmBattleBoostModule(tables, state, pet, 'pet'),
            ...(handbook.size
                ? [
                      {
                          module_type: 8,
                          sub_modules: [
                              {
                                  sub_module_id: 0,
                                  attrs: { attrs: wireAttributes(handbook) },
                                  skills: { skills: [] },
                              },
                          ],
                      },
                  ]
                : []),
        ],
    }
}
