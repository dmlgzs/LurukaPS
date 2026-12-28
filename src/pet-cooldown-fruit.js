import policy from '../configs/pet-cooldown-fruit-policy.json' with { type: 'json' }
import { petGeneProjection } from './pet-gene-projection.js'

const catalogs = new WeakMap()
function cooldownFruits(tables, pet) {
    if (!tables.cooldownFruit || pet.type !== 1 || pet.trial || pet.trail || pet.is_trial || pet.abyss) return
    let catalog = catalogs.get(tables)
    if (catalog) return catalog
    catalog = new Map()
    const cd = tables.get('battle_info').find((row) => row.attrID === 'CD_SKILL')
    // A missing attribute must restore zero when the module is replaced.
    if (
        policy.origin === 'LOCAL' &&
        policy.mode === 'experimental-world-cooldown-base' &&
        cd?.attrVal === 115 &&
        cd.attrDefault === 0 &&
        !cd.attrGroup
    ) {
        for (const item of policy.items) {
            const fruit = tables.find('pet_feed_item', item)
            if (fruit?.type !== 3 || !fruit.dnaParam) continue
            catalog.set(fruit.dnaParam, { item, attribute: cd.attrVal })
        }
    }
    catalogs.set(tables, catalog)
    return catalog
}

// Validate only the actual gene. An unrelated resource change must not
// make every pet load a missing skill or reject a login.
function resolve(tables, catalog, id) {
    const entry = catalog?.get(id)
    if (!entry || entry.amount) return entry
    const projection = petGeneProjection(tables, id)
    if (projection.mode !== 'element' || projection.program.elements.length !== 1) return
    const { formula, parameters: p } = projection.program.elements[0]
    const amount = -p.functionParams[0]
    // GetCooldownCorrection adds the dynamic term and subtracts
    // baseValue/10000. Never send the same native passive as well.
    if (
        p.attributeID !== entry.attribute ||
        p.calculateType !== 2 ||
        p.changeType !== 0 ||
        p.time !== -1 ||
        !p.activeInBigWorld ||
        p.executeTargetType !== 0 ||
        p.changePeopertyConditionArrayDatas.length ||
        p.defaultConditions.length ||
        formula.functionOutput !== 'A/10000' ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount >= 10000
    )
        return
    entry.amount = amount
    return entry
}

export function cooldownFruitItem(tables, pet, geneId) {
    return resolve(tables, cooldownFruits(tables, pet), geneId)?.item
}

// Work from the already validated, level-unlocked, deduplicated startup
// list. The pet profile keeps every gene. Arena and trial skills stay native.
export function worldGeneSkills(tables, pet, skills, attrs) {
    const catalog = cooldownFruits(tables, pet)
    if (!catalog?.size) return skills
    return skills.filter(({ skill_id }) => {
        const bonus = resolve(tables, catalog, skill_id)
        if (!bonus) return true
        if (attrs) attrs.set(bonus.attribute, (attrs.get(bonus.attribute) ?? 0) + bonus.amount)
        return false
    })
}
