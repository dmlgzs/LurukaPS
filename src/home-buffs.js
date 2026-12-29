import { configuredLaborGrade } from './pet-labor.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// One reader for home_talent and home_technology bonuses. The condition rules
// are those of the client's homeBuffManager._checkBuffCondition.
const catalogs = new WeakMap()
const numbers = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)

function compile(row) {
    const ids = numbers(row.buffId)
    if (!ids.length) return []
    const params = String(row.buffParams ?? '').split('|'),
        terms = String(row.buffCondition ?? '')
            .split('|')
            .filter(Boolean)
            .map((term) => term.split('#').map(Number)),
        any = row.buffConditionLogic === 2
    return ids.map((id, index) => ({
        id,
        terms,
        any,
        values: String(params[index] ?? '')
            .split('#')
            .map(Number),
    }))
}
// Wild collection points are saved by point ID. Only the matching building
// of a repaired point supplies its table effects, once per point.
const collectionSources = new WeakMap()
export function repairedCollectionBuffs(tables, state, id) {
    const sites = state.home?.worldCollections
    if (!sites) return []
    let sources = collectionSources.get(tables)
    if (!sources) {
        sources = new Map()
        const sitesByGroup = new Map()
        for (const world of tables.get('home_collection_world')) {
            if (world.type !== 1) continue
            let ids = sitesByGroup.get(world.groupId)
            if (!ids) sitesByGroup.set(world.groupId, (ids = []))
            ids.push(world.id)
        }
        for (const building of tables.get('home_building_collection')) {
            for (const key of numbers(building.buffParamsId)) {
                const row = tables.find('home_buff_params', key)
                if (!row) continue
                for (const buff of compile(row)) {
                    let list = sources.get(buff.id)
                    if (!list) sources.set(buff.id, (list = []))
                    for (const point of sitesByGroup.get(building.groupId) ?? [])
                        list.push({ ...buff, point, building: building.id })
                }
            }
        }
        collectionSources.set(tables, sources)
    }
    const candidates = sources.get(id)
    if (!candidates) return []
    const result = []
    for (const buff of candidates) {
        const entry = sites[buff.point]
        if (
            entry?.collect_id === buff.point &&
            entry.build_id === buff.building &&
            Number.isSafeInteger(entry.guid) &&
            entry.guid > 0
        )
            result.push(buff)
    }
    return result
}

function catalog(tables) {
    let data = catalogs.get(tables)
    if (!data) {
        const group = (rows, key) => {
            const result = new Map()
            for (const row of rows) for (const buff of compile(row)) add(result, buff.id, { ...buff, key: key(row) })
            return result
        }
        const add = (map, id, value) => (map.has(id) ? map.get(id).push(value) : map.set(id, [value]))
        const talents = new Map(),
            talentBuffIds = new Set()
        for (const row of tables.get('home_talent')) {
            const buffs = compile(row)
            talents.set(row.talentId, buffs)
            for (const buff of buffs) talentBuffIds.add(buff.id)
        }
        data = {
            talents,
            talentBuffIds,
            technology: group(tables.get('home_technology'), (row) => [row.type, row.level]),
            constants: new Map(tables.get('game').map((row) => [row.title, Number(row.value)])),
        }
        catalogs.set(tables, data)
    }
    return data
}
export function homeConstant(tables, title, fallback) {
    const value = catalog(tables).constants.get(title) ?? fallback
    ensure(Number.isFinite(value), `Missing home constant ${title}`, ErrorCode.GameConfig)
    return value
}
export function homeBuffMatches(buff, context) {
    if (!buff.terms.length) return true
    const match = ([kind, value]) => context[kind] === value
    return buff.any ? buff.terms.some(match) : buff.terms.every(match)
}
export function hasHomeTalentBuff(tables, id) {
    return catalog(tables).talentBuffIds.has(id)
}
// Every active [value, count...] tuple for one bonus. Percentages stay in
// basis points so callers choose their own exact arithmetic.
export function homeBuffValues(tables, state, id, context = {}, pet) {
    const home = readDraftBranch(state, 'home'),
        levels = home && readDraftField(home, 'technology')?.levels,
        result = []
    if (!levels && !pet?.talent_id?.length) return result
    const data = catalog(tables),
        ids = pet?.talent_id
    // Apply each talent once in the pet's wire order before technology.
    // Float32 time reductions can depend on that order at whole seconds.
    if (ids?.length && data.talentBuffIds.has(id)) {
        for (let i = 0; i < ids.length; ++i) {
            if (ids.indexOf(ids[i]) !== i) continue
            const buffs = data.talents.get(ids[i])
            if (buffs)
                for (const buff of buffs) if (buff.id === id && homeBuffMatches(buff, context)) result.push(buff.values)
        }
    }
    const technology = data.technology.get(id)
    if (technology && levels)
        for (const buff of technology)
            if (levels[buff.key[0]]?.level === buff.key[1] && homeBuffMatches(buff, context)) result.push(buff.values)
    for (const values of result)
        ensure(values.every(Number.isFinite), 'Invalid home bonus parameters', ErrorCode.GameConfig)
    return result
}
export const homeBuffRate = (tables, state, id, context, pet) =>
    homeBuffValues(tables, state, id, context, pet).reduce((sum, [value]) => sum + value, 0)

// GetQualityTimeReduct returns the remaining float32 duration. Both callers
// reconstruct a ratio from it before composing their own buffs and flooring.
const f32 = Math.fround
export function laborTimeReduction(base, raw, tiredMultiplier) {
    let value = f32(raw)
    if (tiredMultiplier !== undefined) value = f32(f32(value * f32(tiredMultiplier)) / 10000)
    const remaining = f32(base - f32(base * f32(Math.max(0, value) / 10000)))
    return f32(f32(base - remaining) / base)
}

// home_labor_efficiency in basis points for a pet's ability, reduced while the
// pet is tired. The client uses the last matching ability in wire order.
export function laborEfficiency(tables, pet, laborType, column, decrease) {
    const labor = pet?.labor_infos
        ?.filter((row) => row.labor_id === laborType && configuredLaborGrade(tables, row.labor_grade))
        .at(-1)
    if (!labor) return 0
    const row = tables.find('home_labor_efficiency', labor.labor_grade)
    ensure(row && Number.isFinite(row[column]), 'Missing home labor efficiency', ErrorCode.GameConfig)
    const value = Math.max(0, row[column])
    return pet.satiety_val < homeConstant(tables, 'PET_HOME_TIRED_SATIETY')
        ? (value * homeConstant(tables, decrease)) / 10000
        : value
}
