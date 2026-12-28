import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { pairs, specialAttributes } from './battle.js'
import { petDuelComprehension } from './pet-duel-comprehension.js'
import { geneStartupSkills } from './pet-dna-skills.js'
import { numericGeneAttributes } from './pet-gene-numeric.js'
import { petSoulAttributes } from './pet-star-soul.js'
import { arenaBaseProperties, arenaBasePropertyValue } from './npc-kibo-properties.js'
const skillLogicIndices = new WeakMap()
const childSkillIndices = new WeakMap()
const individualIndices = new WeakMap()

function individualAttributes(tables) {
    if (!individualIndices.has(tables)) {
        const rows = tables.get('battle_info'),
            groups = new Map()
        for (const row of rows) {
            const [group, kind] = String(row.attrGroup).split('|').map(Number)
            if (group > 0 && kind === 3) groups.set(group, row.attrVal)
        }
        individualIndices.set(tables, {
            hobbies: new Map(tables.get('pet_hobby').map((row) => [row.id, pairs(row.baseAttribute)])),
            ratios: new Set(rows.filter((row) => row.isRatio === 1).map((row) => row.attrVal)),
            extras: new Map(
                rows.map((row) => [
                    row.attrVal,
                    groups.get(Number(String(row.attrGroup).split('|')[0])) ?? row.attrVal,
                ]),
            ),
        })
    }
    return individualIndices.get(tables)
}

export function arenaSkillLevels(tables, modules) {
    let children = childSkillIndices.get(tables)
    if (!children) {
        children = new Map()
        for (const row of tables.get('skill')) {
            if (!row.parentSkill || row.parentSkill === row.id) continue
            if (!children.has(row.parentSkill)) children.set(row.parentSkill, [])
            children.get(row.parentSkill).push(row.id)
        }
        childSkillIndices.set(tables, children)
    }
    const levels = {}
    // GameUtil.RefreshSkill assigns the direct skill and its immediate child
    // table list. It is ordered replacement, not recursive or maximum level.
    for (const module of modules ?? [])
        for (const sub of module.sub_modules ?? [])
            for (const skill of sub.skills?.skills ?? []) {
                const level = skill.skill_lv ?? 1
                levels[skill.skill_id] = level
                for (const child of children.get(skill.skill_id) ?? []) levels[child] = level
            }
    return levels
}
export function arenaSkillLogic(tables, skillId) {
    if (!skillLogicIndices.has(tables))
        skillLogicIndices.set(tables, new Map(tables.get('skillsub_logic').map((row) => [row.skillId, row])))
    return skillLogicIndices.get(tables).get(skillId)
}

export function arenaPetSkills(tables, petId) {
    const pet = tables.find('pet', petId)
    ensure(pet, 'Arena pet configuration unavailable', ErrorCode.GameConfig)
    const skills = new Map()
    for (const field of ['kiboSkillList', 'kiboBPropertyskillList'])
        for (const token of String(pet[field] || '')
            .split('|')
            .filter(Boolean)) {
            const [slot, id, level = 1] = token.split('#').map(Number)
            ensure(
                Number.isInteger(slot) && id > 0 && level > 0,
                'Invalid arena skill configuration',
                ErrorCode.GameConfig,
            )
            skills.set(slot, {
                skill_slot: slot,
                skill_id: id,
                skill_lv: level,
                type: field === 'kiboBPropertyskillList' ? 1 : 0,
            })
        }
    // These are skill IDs, not pet_dna IDs. Keep them as passive skills.
    return [
        ...skills.values(),
        ...String(pet.kiboDnaList || '')
            .split('|')
            .filter(Boolean)
            .map((id) => ({ skill_slot: 0, skill_id: Number(id), skill_lv: 1, type: 0 })),
    ]
}

export function arenaPetAttributes(tables, petId, level, profile = null) {
    const pet = tables.find('pet', petId)
    const growId = Number(tables.get('game').find((row) => row.title === 'PETGROW_ID')?.value)
    const base = tables.find('template_value', pet?.kiboArenaBaseTemplateID || pet?.propertyId)
    const growth = tables.find('template_value', growId + 1000 + level)
    ensure(
        Number.isInteger(level) && level > 0 && base && growth,
        'Arena pet attribute template unavailable',
        ErrorCode.GameConfig,
    )
    const skills = arenaPetSkills(tables, petId),
        values = pairs(base.baseAttribute)
    // DataPropertyUtility.GetSimulatorAttribute/AddSkillBaseAttrConfig.
    for (const skill of skills) {
        if (tables.find('skill', skill.skill_id)?.skillType !== 2) continue
        for (const [id, value] of pairs(tables.find('skillsub_attrup', skill.skill_id)?.attributeList))
            values.set(id, Math.fround((values.get(id) ?? 0) + value))
    }
    const attributes = new Map()
    for (const [id, factor] of pairs(growth.baseAttribute))
        attributes.set(id, (factor * (values.get(id) ?? 1)) / (specialAttributes.has(id) ? 10000 : 1))
    if (profile) {
        const model = individualAttributes(tables),
            hobby = model.hobbies.get(profile.feature || 1)
        ensure(hobby, 'Pet duel hobby configuration is unavailable', ErrorCode.GameConfig)
        // Current PetBaseAttrProvider0601c48d: normal traits use multiplication;
        // ratio traits add their hobby and arena aptitude values instead.
        for (const row of petDuelComprehension(tables, profile)) {
            if (!attributes.has(row.attr_id)) continue
            const before = attributes.get(row.attr_id),
                trait = hobby.get(row.attr_id) ?? 100
            attributes.set(
                row.attr_id,
                model.ratios.has(row.attr_id) ? before + trait + row.value : before * (trait / 100) * (row.value / 100),
            )
        }
    }
    for (const [id, value] of pairs(pet.kiboBaseAttribute))
        attributes.set(id, value / (specialAttributes.has(id) ? 10000 : 1))
    if (profile) {
        for (const [id, value] of numericGeneAttributes(tables, profile))
            attributes.set(id, (attributes.get(id) ?? 0) + value)
        // Current petState.getPetOriginalProperty_New passes heroId0 in arena:
        // no hero inheritance. PetStarSoulAttrProvider remains active and
        // routes cumulative attrSumParam through ResolveAttrGroup.extraId.
        const extras = individualAttributes(tables).extras
        for (const [source, value] of petSoulAttributes(tables, profile)) {
            const id = extras.get(source) ?? source
            attributes.set(id, (attributes.get(id) ?? 0) + value)
        }
    }
    // These are the pre-initialization wire values. SPSystem overwrites its
    // runtime bases later; publishing simulator zeroes/capacity here discards
    // the current roster contract and its outside-battle preview values.
    // Keep wire fixed-point units: the receiving client performs its normal
    // SpecialAttList conversion. Do not apply old-mode KIBO_DUEL_TEMPLATE_*.
    const attrs = {
        attrs: [...attributes]
            .sort((a, b) => a[0] - b[0])
            .map(([attr_id, value]) => {
                const raw = value * (specialAttributes.has(attr_id) ? 10000 : 1)
                ensure(
                    Number.isSafeInteger(Math.trunc(raw)),
                    'Arena attribute exceeds numeric range',
                    ErrorCode.GameConfig,
                )
                return { attr_id, attr_val: String(Math.trunc(raw)) }
            }),
    }
    const hp = arenaBasePropertyValue(tables, arenaBaseProperties(tables, attrs), 5)
    ensure(hp > 0 && hp <= 0xffffffff, 'Invalid arena pet HP', ErrorCode.GameConfig)
    return {
        attrs,
        skills: [
            { module_type: 4, sub_modules: [{ sub_module_id: 0, attrs: { attrs: [] }, skills: { skills } }] },
            ...(profile
                ? [
                      {
                          module_type: 5,
                          sub_modules: [
                              {
                                  sub_module_id: 0,
                                  attrs: { attrs: [] },
                                  skills: { skills: geneStartupSkills(tables, profile, { includeNumeric: true }) },
                              },
                          ],
                      },
                  ]
                : []),
        ],
        hp,
    }
}
