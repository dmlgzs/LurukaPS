import policy from '../configs/pet-grade-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

ensure(
    policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.model === 'level-dna-recommended-aptitudes' &&
        Number.isSafeInteger(policy.levelScale) &&
        policy.levelScale > 0 &&
        policy.lowPotential === 'use-actual-sum' &&
        policy.missingDefinition === 'existing-attribute-estimate' &&
        policy.migration === 'login-once-exact-previous-estimate',
    'Invalid local pet grade policy',
    ErrorCode.GameConfig,
)

// Inferred from distinct 6517 profiles. Compute in hundredths until the final
// floor so a binary float representation of a rarity does not cost a point.
const models = new WeakMap()

function model(tables) {
    let data = models.get(tables)
    if (data) return data
    const settings = new Map(tables.get('game').map((r) => [r.title, Number(r.value)]))
    const factors = new Map()
    for (const row of tables.get('pet_grade')) {
        const key = row.petRank + ':' + row.petRare
        const percent = Math.round(row.petRareParam * 100)
        // Every letter tier in a stage/rarity group must agree on the factor.
        if (
            !Number.isSafeInteger(percent) ||
            percent <= 0 ||
            percent / 100 !== row.petRareParam ||
            (factors.has(key) && factors.get(key) !== percent)
        )
            factors.set(key, null)
        else factors.set(key, percent)
    }
    const dimensions = new Map()
    for (const row of tables.get('pet_talent_upgrade')) {
        if (!dimensions.has(row.attrId)) dimensions.set(row.attrId, { bit: 1 << dimensions.size, levels: new Set() })
        dimensions.get(row.attrId).levels.add(row.level)
    }
    const base = settings.get('PET_SCORE_PARA1'),
        growth = settings.get('PET_SCORE_PARA2'),
        normalizer = settings.get('PET_SCORE_MIN_SUMLEVEL'),
        impact = settings.get('PET_SCORE_RATE_IMPACT'),
        singleOffset = settings.get('PET_SCORE_TALENT_PARAM'),
        dualOffset = settings.get('PET_SCORE_SPECIES_PARAM'),
        minimum = settings.get('PET_GRADE_SCORE_MIN')
    const species = new Map()
    if (
        dimensions.size === 6 &&
        [base, growth, normalizer, impact, singleOffset, dualOffset, minimum].every(
            (n) => Number.isSafeInteger(n) && n > 0,
        )
    ) {
        for (const row of tables.get('pet')) {
            const percent = factors.get(row.petStage + ':' + row.petrare)
            if (!percent || !row.attrRecommend) continue
            const ids = String(row.attrRecommend).split('|').map(Number)
            if (ids.length > 2 || new Set(ids).size !== ids.length || !ids.every((id) => dimensions.has(id))) continue
            // Use doubled weights for the half-point dual recommendation.
            const single = ids.length === 1
            species.set(row.id, {
                percent,
                first: ids[0],
                second: ids[1],
                bonus: single ? 2 * (impact - 1) : impact - 2,
                offset: 2 * (single ? singleOffset : dualOffset),
            })
        }
    }
    data = { species, dimensions, base, growth, normalizer, minimum }
    models.set(tables, data)
    return data
}

export function inferredPetGrade(tables, pet) {
    const config = model(tables),
        rule = config.species.get(pet.config_id)
    if (
        !rule ||
        !Number.isSafeInteger(pet.lv) ||
        pet.lv < 1 ||
        !Array.isArray(pet.comprehension) ||
        pet.comprehension.length !== config.dimensions.size
    )
        return
    let seen = 0,
        total = 0,
        recommended = 0
    for (const row of pet.comprehension) {
        const dimension = config.dimensions.get(row?.attr_id)
        if (!dimension || seen & dimension.bit || !dimension.levels.has(row.level)) return
        seen |= dimension.bit
        total += row.level
        if (row.attr_id === rule.first || row.attr_id === rule.second) recommended += row.level
    }
    let base = config.base
    for (const row of pet.gene_infos ?? []) {
        const points = tables.find('pet_dna', row?.gene_id)?.gradeScore
        if (!Number.isSafeInteger(points)) return
        base += points
    }
    const weight = 2 * total + rule.bonus * recommended - rule.offset
    const scaled = (base * policy.levelScale + pet.lv * config.growth) * rule.percent * weight
    if (!Number.isSafeInteger(scaled)) return
    return Math.max(config.minimum, Math.floor(scaled / (2 * 100 * policy.levelScale * config.normalizer)))
}
