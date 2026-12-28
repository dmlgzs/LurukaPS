import { readDraftField } from './dirty-rows.js'
import { heroModules, petModules, templateProducts, specialAttributes } from './battle.js'
import { temporaryHeroes, temporaryPets } from './trial-actors.js'
import { enemyCamp, enemyDefinition } from './enemy-state.js'
import { findActor } from './roster-index.js'
import { petView } from './roster-draft.js'
import { combatBases } from './combat-base-properties.js'
import { combatPropertyValue } from './npc-kibo-properties.js'
import { battleDerived } from './battle-resident.js'
import { gmBattleBoosted } from './gm-session-battle.js'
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
    // An enemy is neither owned nor temporary; ask that first, since most
    // lookups in a report are for the target.
    const owned = battleDerived(
        c,
        'actor:' + uuid,
        (state) => ownedBreakActor(c.tables, state, uuid),
        gmBattleBoosted(c.tables, readDraftField(c.state.player, 'basic_info').id),
    )
    if (owned) {
        c.breakActors.set(uuid, owned)
        return owned
    }
    const enemy = enemyDefinition(c.tables, c.state, uuid, c.fixedSpawns),
        known = enemy && c.battleResident?.enemies.get(enemy)
    if (known) {
        c.breakActors.set(uuid, known)
        return known
    }
    let bases, level, camp
    if (enemy && !enemy.npc_duel) {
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
        camp = enemyCamp(enemy, pack)
    } else return null
    const result = { bases, level, camp, enemy, skills: {}, grade: 0, player: false }
    c.breakActors.set(uuid, result)
    c.battleResident?.enemies.set(enemy, result)
    return result
}
function ownedBreakActor(tables, state, uuid) {
    const heroes = state.player.heros_info.heros,
        hero = findActor(heroes, uuid) ?? temporaryHeroes(state).find((h) => h.guid === uuid),
        pet = hero ? null : (findActor(petView(state), uuid) ?? temporaryPets(state).find((p) => p.guid === uuid))
    if (!hero && !pet) return null
    const info = hero
            ? heroModules(tables, state, hero, true)
            : petModules(tables, state, pet, [...heroes, ...temporaryHeroes(state)]),
        attrs = new Map(),
        skills = {}
    for (const module of info.modules)
        for (const sub of module.sub_modules) {
            for (const row of sub.attrs?.attrs ?? [])
                attrs.set(row.attr_id, (attrs.get(row.attr_id) ?? 0) + Number(row.attr_val))
            for (const row of sub.skills?.skills ?? []) skills[row.skill_id] = row.skill_lv
        }
    return {
        bases: combatBases(tables, attrs),
        level: hero?.hero_lv ?? pet.lv,
        camp: 2,
        enemy: null,
        skills,
        grade: hero ? (hero.hero_grade ?? 0) : null,
        player: true,
    }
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
