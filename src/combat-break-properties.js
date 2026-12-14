import { heroModules, petModules, templateProducts, specialAttributes } from './battle.js'
import { temporaryHeroes, temporaryPets } from './trial-actors.js'
import { enemyDefinition } from './enemy-state.js'
import { findActor } from './roster-index.js'
import { petView } from './roster-draft.js'
import { combatBases } from './combat-base-properties.js'
import { combatPropertyValue } from './npc-kibo-properties.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const F = Math.fround
// A growth row can be shared by different monsters. Match both source
// strings before reusing its most recent immutable base.
const enemyTemplates = new WeakMap()
export function enemyBreakBases(base, growth) {
    const cached = enemyTemplates.get(growth)
    if (cached && cached.base === base.baseAttribute && cached.growth === growth.baseAttribute) return cached.bases
    const bases = {}
    for (const [id, value] of templateProducts(base.baseAttribute, growth.baseAttribute)) {
        bases[id] = Object.freeze({ base: F(F(value) / (specialAttributes.has(id) ? 10000 : 1)), percent: 0, extra: 0 })
    }
    Object.freeze(bases)
    if (Object.keys(bases).length <= 256)
        enemyTemplates.set(growth, { base: base.baseAttribute, growth: growth.baseAttribute, bases })
    return bases
}
export function breakActor(c, uuid) {
    c.breakActors ??= new Map()
    if (c.breakActors.has(uuid)) return c.breakActors.get(uuid)
    const heroes = c.state.player.heros_info.heros,
        hero = findActor(heroes, uuid) ?? temporaryHeroes(c.state).find((h) => h.guid === uuid),
        pet = hero ? null : (findActor(petView(c.state), uuid) ?? temporaryPets(c.state).find((p) => p.guid === uuid)),
        enemy = hero || pet ? null : enemyDefinition(c.tables, c.state, uuid, c.fixedSpawns)
    let bases, level, camp
    const skills = {}
    if (hero || pet) {
        const info = hero
                ? heroModules(c.tables, c.state, hero, true)
                : petModules(c.tables, c.state, pet, [...heroes, ...temporaryHeroes(c.state)]),
            attrs = new Map()
        for (const module of info.modules)
            for (const sub of module.sub_modules) {
                for (const row of sub.attrs?.attrs ?? [])
                    attrs.set(row.attr_id, (attrs.get(row.attr_id) ?? 0) + Number(row.attr_val))
                for (const row of sub.skills?.skills ?? []) skills[row.skill_id] = row.skill_lv
            }
        bases = combatBases(c.tables, attrs)
        level = hero?.hero_lv ?? pet.lv
        camp = 2
    } else if (enemy && !enemy.npc_duel) {
        const pack = c.tables.find('enemy_pack', enemy.pack_id),
            config = c.tables.find('enemy', enemy.config_id),
            property = c.tables.find('unit_property', pack?.propertyId || config?.propertyId),
            base = c.tables.find('template_value', property?.baseAttributeId),
            growth = c.tables.find(
                'template_value',
                (3000 + (pack?.templateID || config?.enemyType)) * 1000 + enemy.level,
            )
        if (!base || !growth) return null
        bases = enemyBreakBases(base, growth)
        level = enemy.level
        camp = pack?.ECampType ?? 2
    } else return null
    const result = {
        bases,
        level,
        camp,
        enemy,
        skills,
        grade: hero?.hero_grade ?? (pet ? null : 0),
        player: !!(hero || pet),
    }
    c.breakActors.set(uuid, result)
    return result
}
export function breakProperty(c, uuid, id, normalized = true, tags = null, component = 0, snapshot = null) {
    const actor = snapshot?.[uuid] ?? breakActor(c, uuid)
    if (!actor) return null
    return combatPropertyValue(
        c.tables,
        actor.bases,
        snapshot?.[uuid]?.changes ?? c.state.combat.entities?.[uuid]?.break_properties,
        id,
        normalized,
        tags,
        component,
    )
}
export function observeBreakProperties(c, request) {
    const battle = c.state.combat,
        previous = battle.entities[request.uuid],
        changes = { ...previous?.break_properties }
    for (const row of request.attrButeInfos ?? []) {
        const values = { ...changes[row.attrId] }
        ensure((row.attr_values ?? []).length <= 256, 'Too many combat property components', ErrorCode.GameConfig)
        for (const entry of row.attr_values ?? []) {
            const type = entry.attr_type ?? 0,
                tag = entry.attr_tag ?? 0,
                value = entry.value ?? 0
            if (![3, 4, 5, 6].includes(type)) continue
            ensure(
                Number.isFinite(value) && Math.abs(value) < 2 ** 47,
                'Invalid combat property component',
                ErrorCode.GameConfig,
            )
            const key = type === 6 ? '6:0' : `${type}:${tag}`
            // ApplyServerMaxWeakPoint installs its own force property. Its
            // echoed value is not an additional actor buff to multiply again.
            if (row.attrId === 201 && type === 6 && value === battle.breakValues?.[request.uuid]?.max_val) continue
            if (type === 6 ? value === -100000 : value === 0) delete values[key]
            else values[key] = value
        }
        ensure(Object.keys(values).length <= 256, 'Too many stored combat property components', ErrorCode.GameConfig)
        changes[row.attrId] = values
    }
    battle.entities[request.uuid] = { ...previous, break_properties: changes }
    c.breakActors?.delete(request.uuid)
}
