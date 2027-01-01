import { readTable } from './table-source.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// The two external tables live for this process. Compile a tier only on
// demand so bad data for an unrelated hero cannot block login or combat.
const grades = Map.groupBy(readTable('hero_grade'), (row) => row.heroId)
const effects = Map.groupBy(readTable('hero_grade_effect'), (row) => row.heroId)
for (const rows of grades.values()) rows.sort((a, b) => a.grade - b.grade)
const compiled = new WeakMap()
const rootSets = new WeakMap()

// TDHeroTable.HasActivatedGradeUp checks every unlocked tier, not only the last one.
function activated(tiers, grade) {
    return tiers?.some((row) => row.grade > 0 && row.grade <= grade && row.isGradeUp === 1)
}
export function mainHeroRarity(config, grade, tiers = grades.get(config.id)) {
    if (config.grade_up_rarity > 0 && activated(tiers, grade)) return config.grade_up_rarity
    return config.rarity
}

// The active form keeps its identity, learned slots and equipment. Only
// definitions explicitly supplied by the promoted tier replace base data.
const gradeTiers = new WeakMap()
export function heroCombatConfig(tables, hero, config = tables.find('hero', hero.conf_id)) {
    if (!(hero.hero_grade > 0) || !(config?.grade_up_id > 0 || config?.grade_up_battleinfo_id > 0)) return config
    let index = gradeTiers.get(tables)
    if (!index) {
        index = new Map()
        gradeTiers.set(tables, index)
    }
    let entry = index.get(config.id)
    if (!entry) {
        entry = { tiers: tables.get('hero_grade').filter((row) => row.heroId === config.id) }
        index.set(config.id, entry)
    }
    if (!activated(entry.tiers, hero.hero_grade)) return config
    if (!entry.upgraded) {
        const battle =
            config.grade_up_battleinfo_id > 0
                ? tables.find('hero_battle_info', config.grade_up_battleinfo_id)
                : undefined
        ensure(
            !(config.grade_up_battleinfo_id > 0) || battle,
            'Missing upgraded hero battle configuration',
            ErrorCode.HeroGradeConfigInvalid,
        )
        entry.upgraded = {
            ...config,
            propertyId: config.grade_up_id > 0 ? config.grade_up_id : config.propertyId,
            skillSystem: battle?.skillSystem || config.skillSystem,
            gradeBattleInfo: battle,
        }
    }
    return entry.upgraded
}

export function heroGradeRows(heroId) {
    return grades.get(heroId)?.map((row) => ({ ...row })) ?? []
}

function appendElements(set, effect) {
    for (const token of String(effect.gradeSkill || '').split('|')) {
        if (!token) continue
        const id = Number(token)
        ensure(Number.isSafeInteger(id) && id > 0, 'Invalid hero grade element', ErrorCode.HeroGradeConfigInvalid)
        set.add(id)
    }
}

export function heroGradeElementIds(heroId) {
    const rows = effects.get(heroId)
    if (!rows) return new Set()
    let ids = rootSets.get(rows)
    if (!ids) {
        ids = new Set()
        for (const row of rows) appendElements(ids, row)
        rootSets.set(rows, ids)
    }
    return new Set(ids)
}

export function heroGradeEffects(hero) {
    const configured = grades.get(hero.conf_id)
    if (!configured) return { attrs: new Map(), skills: [], elements: [], switches: new Map() }
    const grade = hero.hero_grade ?? 0
    ensure(
        Number.isInteger(grade) && grade >= 0 && grade <= configured.at(-1).grade,
        'Invalid saved hero grade',
        ErrorCode.GameConfig,
    )
    const current = configured[grade]
    ensure(current?.grade === grade, 'Missing hero grade tier', ErrorCode.HeroGradeConfigInvalid)
    let spec = compiled.get(current)
    if (!spec) {
        spec = compileTier(configured, current)
        compiled.set(current, spec)
    }
    // A caller may sort or extend its projection, never the shared definition.
    return { attrs: new Map(spec.attrs), skills: [], elements: [...spec.elements], switches: new Map(spec.switches) }
}

function compileTier(configured, current) {
    const grade = current.grade
    const attrs = new Map(),
        switches = new Map(),
        elements = new Set()
    for (let tier = 0; tier <= grade; tier++) {
        const row = configured[tier]
        ensure(row?.grade === tier, 'Missing hero grade tier', ErrorCode.HeroGradeConfigInvalid)
        for (const token of String(row.mainAttr || '')
            .split('|')
            .filter(Boolean)) {
            const [id, amount, ...extra] = token.split('#').map(Number)
            ensure(
                !extra.length && Number.isSafeInteger(id) && id > 0 && Number.isFinite(amount),
                'Invalid hero grade attribute',
                ErrorCode.HeroGradeConfigInvalid,
            )
            attrs.set(id, (attrs.get(id) ?? 0) + amount)
        }
    }
    // mainSkill is a hero_grade_effect key, not a battle skill ID. Native
    // InitHeroGradeElement/ReplaceHeroGradeSkill reads the current tier only;
    // these effect rows already contain cumulative lists.
    for (const key of String(current.mainSkill || '')
        .split('|')
        .filter(Boolean)
        .map(Number)) {
        const effect = effects.get(current.heroId)?.find((row) => row.id === key)
        ensure(effect, 'Hero grade effect unavailable', ErrorCode.HeroGradeConfigInvalid)
        appendElements(elements, effect)
        for (const token of String(effect.switchSkill || '')
            .split('|')
            .filter(Boolean)) {
            const [from, to, ...extra] = token.split('#').map(Number)
            ensure(
                !extra.length && [from, to].every((id) => Number.isSafeInteger(id) && id > 0),
                'Invalid hero grade skill replacement',
                ErrorCode.HeroGradeConfigInvalid,
            )
            switches.set(from, to)
        }
    }
    // Runtime grade elements are supplied by11904's owned-element lifecycle;
    // never serialize their config keys as UnitSkillInfo skills.
    return { attrs, elements, switches }
}
export function nextHeroGrade(tables, hero) {
    const config = tables.find('hero', hero.conf_id)
    ensure(config?.isUsable === 1, 'Hero grade configuration unavailable', ErrorCode.HeroGradeConfigInvalid)
    const grade = hero.hero_grade ?? 0,
        maximum = Number(tables.get('game').find((row) => row.title === 'HERO_MAX_GRADE')?.value)
    ensure(
        Number.isSafeInteger(maximum) && maximum > 0 && Number.isInteger(grade) && grade >= 0,
        'Invalid hero grade progression',
        ErrorCode.GameConfig,
    )
    ensure(grade < maximum, 'Hero grade limit reached', ErrorCode.HeroGradeMax)
    const costs = String(config.gradeUpItem || '')
        .split('|')
        .filter(Boolean)
    ensure(costs.length === maximum, 'Hero grade costs unavailable', ErrorCode.HeroGradeConfigInvalid)
    const [id, count, ...extra] = costs[grade].split('#').map(Number)
    ensure(
        !extra.length &&
            Number.isSafeInteger(id) &&
            id > 0 &&
            Number.isSafeInteger(count) &&
            count > 0 &&
            tables.find('common_item', id),
        'Invalid hero grade cost',
        ErrorCode.HeroGradeConfigInvalid,
    )
    const reward = grades.get(hero.conf_id)?.find((row) => row.grade === grade + 1)
    ensure(reward, 'Next hero grade configuration unavailable', ErrorCode.HeroGradeConfigInvalid)
    return { grade: grade + 1, costs: new Map([[id, count]]), reward: reward.reward }
}
