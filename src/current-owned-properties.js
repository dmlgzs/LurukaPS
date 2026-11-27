import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { currentMapFormation } from './current-map-member.js'
import { currentWorldActorInfo } from './current-world-player.js'
import { mergeSharedBattleAttributes } from './shared-battle-attributes.js'

const F = Math.fround,
    scaled = new Set([1, 3, 5, 201, 229, 230]),
    catalogues = new WeakMap()

function catalogue(tables) {
    let result = catalogues.get(tables)
    if (!result) {
        const rows = tables.get('skill_entry'),
            skills = new Map(),
            entries = new Map()
        for (const row of rows) {
            // Current GetSkillIndex maps skillId/lv to subSkillId;the
            // fallback scans skillEntryId/lv. These are distinct namespaces.
            skills.set(`${row.skillId}:${row.skillLv}`, row.subSkillId)
            if (!entries.has(`${row.skillEntryId}:${row.skillLv}`))
                entries.set(`${row.skillEntryId}:${row.skillLv}`, row)
        }
        result = { battle: tables.get('battle_info'), skills, entries, byId: new Map(rows.map((row) => [row.Id, row])) }
        catalogues.set(tables, result)
    }
    return result
}

function wireFloat(value) {
    const text = String(value ?? '0')
    ensure(
        /^-?\d+$/.test(text) &&
            (typeof value !== 'number' || Number.isSafeInteger(value)) &&
            BigInt(text) >= -(1n << 63n) &&
            BigInt(text) < 1n << 63n,
        'Owned attribute module has an invalid int64',
        ErrorCode.GameConfig,
    )
    const signed = BigInt(text),
        negative = signed < 0n,
        integer = negative ? -signed : signed,
        shift = Math.max(0, integer.toString(2).length - 24)
    if (!shift) return Number(signed)
    const bits = BigInt(shift),
        half = 1n << (bits - 1n),
        remainder = integer & ((1n << bits) - 1n)
    let significant = integer >> bits
    if (remainder > half || (remainder === half && (significant & 1n) === 1n)) significant++
    // Avoid double rounding int64 -> double -> float at a float midpoint.
    return F((negative ? -1 : 1) * Number(significant) * 2 ** shift)
}

export function currentModuleProperties(tables, info, pet = false) {
    const config = catalogue(tables),
        definitions = new Map(config.battle.map((row) => [row.attrVal, row])),
        attributes = new Map(),
        modules = new Map()
    const add = (id, amount) => {
        if (!id) return
        let value = wireFloat(amount)
        if (scaled.has(id)) value = F(value / 10000)
        const row = attributes.get(id) ?? { base: 0, extra: 0, percent: 0 },
            group = Math.trunc(id / 1000)
        if (group === 0) row.base = F(row.base + value)
        else if (group === 1) row.percent = F(row.percent + F(value / 10000))
        else if (group === 2) row.extra = F(row.extra + value)
        const [parent, member] = String(definitions.get(id)?.attrGroup ?? '')
            .split('|')
            .map(Number)
        if (parent > 0 && parent !== id) {
            const target = attributes.get(parent) ?? { base: 0, extra: 0, percent: 0 }
            if (member === 2) target.percent = row.percent
            else if (member === 3) target.extra = row.extra
            attributes.set(parent, target)
        }
        attributes.set(id, row)
    }
    // AttrModuleInfo replaces the same submodule in insertion order.
    for (const module of info.modules ?? []) {
        if (!modules.has(module.module_type)) modules.set(module.module_type, new Map())
        for (const sub of module.sub_modules ?? []) modules.get(module.module_type).set(sub.sub_module_id ?? 0, sub)
    }
    for (const [type, subs] of modules) {
        if (!pet && type === 7) continue // HeroData.RefreshAttributes passes skip7=true.
        for (const sub of subs.values()) {
            for (const row of sub.attrs?.attrs ?? []) add(row.attr_id, row.attr_val)
            if (pet) continue // PetData.RefreshAttributes packs attributes only.
            for (const skill of sub.skills?.skills ?? []) {
                if (!(skill.skill_id > 0)) continue
                const key = `${skill.skill_id}:${skill.skill_lv ?? 0}`,
                    mapped = config.byId.get(config.skills.get(key)),
                    entry = mapped?.Id ? mapped : config.entries.get(key)
                for (const tuple of String(entry?.mainAttr ?? '').split('|')) {
                    if (!tuple) continue
                    const parts = tuple.split('#')
                    if (parts.length >= 2) add(Number(parts[0]), parts[1])
                }
            }
        }
    }
    // SetAllBasePropertyValue fills current defaults without wire scaling.
    for (const row of config.battle)
        if (!attributes.has(row.attrVal) && row.attrDefault !== -10000)
            attributes.set(row.attrVal, { base: F(row.attrDefault), extra: 0, percent: 0 })
    if (attributes.has(5)) attributes.get(5).base = F(Math.trunc(attributes.get(5).base))
    return [...attributes].map(([attrId, value]) => ({
        attrId,
        attr_values: [
            { attr_type: 0, value: value.base },
            { attr_type: 1, value: value.extra },
            { attr_type: 2, value: value.percent },
            { attr_type: 6, value: -100000 },
        ],
    }))
}

export function currentOwnedParentProperties(tables, state, uuid, updates = []) {
    const info = currentWorldActorInfo(tables, state).attributes.heros.find((row) => String(row.hero_guid) === uuid)
    ensure(info, 'Independent parent is outside the current owned formation', ErrorCode.InvalidTarget)
    const pet = !currentMapFormation(state).heroes.some((row) => String(row.guid) === uuid),
        rows = currentModuleProperties(tables, info, pet),
        modes = Object.fromEntries(rows.map((row) => [row.attrId, false])),
        dynamic = updates.map((row) => ({
            ...row,
            attr_values: row.attr_values.filter((entry) => (entry.attr_type ?? 0) >= 3),
        }))
    for (const row of dynamic)
        for (const entry of row.attr_values)
            if (entry.attr_type === 6) modes[row.attrId] = F(entry.value ?? 0) !== -100000
    return {
        unit_id: uuid,
        property_source: 'current-owned-attribute-modules',
        reported_attributes: mergeSharedBattleAttributes(tables, rows, dynamic),
        property_force_modes: modes,
    }
}
