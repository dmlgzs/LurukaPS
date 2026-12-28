import { AdminError } from './admin-gm.js'
import { petGeneProjection } from './pet-gene-projection.js'
import { requireNoMutationPending } from './pet-mutation-state.js'
import { hatchStarPalettes } from './hatch-effects.js'
import { applyGMPetAppearance, parseGMPetSpecial } from './gm-pet-appearance.js'

const check = (ok, text) => {
    if (!ok) throw new AdminError(400, text)
}
const owns = (value, key) => Object.hasOwn(value, key)
const option = (id, name) => ({ id, name, enabled: true })
const constant = (tables, key) => Number(tables.get('game').find((r) => r.title === key)?.value)
const catalogs = new WeakMap()
function genes(tables) {
    if (!catalogs.has(tables))
        catalogs.set(tables, [
            option(0, '空槽'),
            ...tables.get('pet_dna').map((row) => {
                try {
                    petGeneProjection(tables, row.id)
                    return option(row.id, `${row.name || '未命名'} · ${row.id} · 稀有度${row.rarity}`)
                } catch {
                    return {
                        id: row.id,
                        name: `${row.name || '未命名'} · ${row.id}`,
                        enabled: false,
                        reason: '当前模型不支持',
                    }
                }
            }),
        ])
    return catalogs.get(tables)
}
const skillLevels = new WeakMap()
export function skillLevelRows(tables, skillId) {
    if (!skillLevels.has(tables))
        skillLevels.set(
            tables,
            Map.groupBy(tables.get('skill_level'), (row) => row.skillId),
        )
    return skillLevels.get(tables).get(skillId) ?? []
}
export function petEditFields(tables, pet, add, state) {
    const select = (key, label, group, choices, value) => {
        const options = choices.some((r) => r.id === value)
            ? choices
            : [...choices, { id: value, name: `保留原值 · ${value}`, enabled: false, reason: '不在当前配置中' }]
        add({ key, label, group, type: 'select', options }, value)
    }
    const number = (key, label, group, min, max, value) => add({ key, label, group, type: 'number', min, max }, value)
    if (state && !state.home?.productionWork?.pets?.[pet.guid]) {
        const cap = tables.find('pet_home_talent', pet.config_id)?.satietyScore
        if (Number.isSafeInteger(cap) && cap > 0 && Number.isSafeInteger(pet.satiety_val) && pet.satiety_val <= cap)
            number('satiety', '饱食度', '家园与劳动', 0, cap, pet.satiety_val)
        for (const job of pet.labor_infos ?? []) {
            const name = tables.find('home_labor_type', job.labor_id)?.name
            if (
                name &&
                job.labor_grade > 0 &&
                job.upper_labor_grade >= job.labor_grade &&
                tables.find('home_labor_efficiency', job.upper_labor_grade)
            )
                number(
                    'laborGrade' + job.labor_id,
                    name + '等级',
                    '家园与劳动',
                    1,
                    job.upper_labor_grade,
                    job.labor_grade,
                )
        }
    }
    const palettes = tables.find('pet', pet.config_id)?.petColorParam ? hatchStarPalettes(tables, pet.config_id) : []
    select(
        'colorful',
        '星彩配色',
        '外观配色',
        [option(0, '自动抽取（仅星彩类型）'), ...palettes.map((r) => option(r.id, `星彩 · ${r.id}`))],
        pet.colorful ?? 0,
    )
    for (let pos = 1; pos <= constant(tables, 'PET_DNA_MAX_NUM'); pos++)
        select(
            `gene${pos}`,
            `基因槽 ${pos}${pet.ur_pos === pos ? '（保留闪光标记槽）' : ''}`,
            '基因',
            genes(tables),
            pet.gene_infos?.find((r) => r.pos === pos)?.gene_id ?? 0,
        )
    const talents = [
        option(0, '无'),
        ...tables
            .get('home_talent')
            .map((r) => option(r.talentId, `${r.talentName || '未命名'} Lv.${r.talentLevel} · ${r.talentId}`)),
    ]
    for (let slot = 0; slot < 3; slot++)
        select(`talent${slot}`, `家园天赋 ${slot + 1}`, '家园天赋', talents, pet.talent_id?.[slot] ?? 0)
    for (const attr of tables.get('pet_learningenum')) {
        const saved = pet.comprehension?.find((r) => r.attr_id === attr.attributeEnum)
        if (!saved) continue
        const levels = tables.get('pet_talent_upgrade').filter((r) => r.attrId === attr.attributeEnum)
        number(
            `potential${attr.attributeEnum}`,
            `${attr.name}资质等级`,
            '六维资质',
            Math.max(1, saved.init_level ?? 1),
            Math.max(...levels.map((r) => r.level)),
            saved.level,
        )
    }
    for (const skill of pet.inherent_skills ?? []) {
        const levels = skillLevelRows(tables, skill.skill_id)
        if (!levels.length) continue
        number(
            `petSkill${skill.skill_slot}`,
            `${levels[0].skillName || '技能'} · ${skill.skill_id}（槽${skill.skill_slot}）`,
            '技能等级',
            Math.min(...levels.map((r) => r.level)),
            Math.max(...levels.map((r) => r.level)),
            skill.skill_lv,
        )
    }
}
export function applyPetEdits(tables, state, pet, changes, fields, rng) {
    for (const field of fields.filter((f) => f.group && owns(changes, f.key))) {
        const n = changes[field.key]
        check(
            Number.isSafeInteger(n) &&
                (field.type === 'select'
                    ? field.options.some((r) => r.id === n && r.enabled)
                    : n >= field.min && n <= field.max),
            `${field.label}无效`,
        )
    }
    if (owns(changes, 'satiety') || Object.keys(changes).some((key) => key.startsWith('laborGrade'))) {
        check(!state.home?.productionWork?.pets?.[pet.guid], '该奇波关联生产记录，请重新读取')
        if (owns(changes, 'satiety')) {
            // The idle fractional balance is optional. Restart it at the new whole value.
            if (state.petSatietyBalances?.pets) delete state.petSatietyBalances.pets[pet.guid]
            pet.satiety_val = changes.satiety
        }
        for (const job of pet.labor_infos ?? []) {
            const key = 'laborGrade' + job.labor_id
            if (!owns(changes, key) || changes[key] === job.labor_grade) continue
            check(tables.find('home_labor_efficiency', changes[key]), '劳动效率配置不存在')
            job.labor_grade = changes[key]
            job.labor_exp = 0
        }
    }
    const genomeChanged = Object.keys(changes).some((k) => /^gene\d+$/.test(k))
    if (genomeChanged) {
        requireNoMutationPending(state, pet.guid)
        const result = [],
            counts = new Map(),
            max = constant(tables, 'PET_DNA_MAX_NUM')
        for (let pos = 1; pos <= max; pos++) {
            const old = pet.gene_infos?.find((r) => r.pos === pos),
                id = changes[`gene${pos}`] ?? old?.gene_id ?? 0
            if (pet.ur_pos === pos) check(id === old?.gene_id, '请保留闪光标记槽的原基因')
            if (!id) continue
            check(pos === result.length + 1, '基因槽必须连续，空槽只能位于末尾')
            const gene = old?.gene_id === id ? { ...old } : { pos, gene_id: id, gene_lv: 1 }
            petGeneProjection(tables, id, gene.gene_lv)
            counts.set(id, (counts.get(id) ?? 0) + 1)
            check(counts.get(id) <= constant(tables, 'PET_SAME_DNA_NUM'), '同类基因数量超过配置上限')
            result.push(gene)
        }
        check(result.length > 0, '至少保留一个基因，避免登录时重新初始化')
        check(
            result.filter((r) => tables.find('pet_dna', r.gene_id)?.nestCoopTag === 1).length <=
                constant(tables, 'NESTCOOP_DEVIANT_PETDNA_LIMIT'),
            '异变基因数量超过配置上限',
        )
        pet.gene_infos = result
        pet.gene_state = Math.max(pet.gene_state ?? 0, Math.ceil(result.length / 2))
    }
    if (Object.keys(changes).some((k) => /^talent\d+$/.test(k))) {
        const ids = Array.from({ length: 3 }, (_, i) => changes[`talent${i}`] ?? pet.talent_id?.[i] ?? 0).filter(
            Boolean,
        )
        const rows = ids.map((id) => tables.get('home_talent').find((r) => r.talentId === id))
        check(
            rows.every(Boolean) && new Set(rows.map((r) => r.talentGroupId)).size === ids.length,
            '家园天赋不存在或同组重复',
        )
        pet.talent_id = ids
    }
    for (const value of pet.comprehension ?? []) {
        const key = `potential${value.attr_id}`
        if (!owns(changes, key)) continue
        const row = tables.get('pet_talent_upgrade').find((r) => r.attrId === value.attr_id && r.level === changes[key])
        check(row && Number.isSafeInteger(row.InterA) && row.InterA === row.InterB, '资质数值曲线不可用')
        value.level = row.level
        value.value = row.InterA
        value.cur_exp = 0
    }
    for (const skill of pet.inherent_skills ?? []) {
        const key = `petSkill${skill.skill_slot}`
        if (!owns(changes, key)) continue
        check(
            skillLevelRows(tables, skill.skill_id).some((r) => r.level === changes[key]),
            '技能等级配置不存在',
        )
        skill.skill_lv = changes[key]
    }
    if (owns(changes, 'special') || owns(changes, 'colorful')) {
        const special = changes.special ?? pet.special ?? 0,
            star = [4, 5].includes(special)
        const palette = changes.colorful ?? (star && [4, 5].includes(pet.special) ? (pet.colorful ?? 0) : 0)
        check(star || palette === 0, '具体星彩配色仅适用于星彩或闪光星彩')
        if (star && palette) {
            check(
                hatchStarPalettes(tables, pet.config_id).some((r) => r.id === palette),
                '该品种不可用此星彩配色',
            )
            applyGMPetAppearance(tables, pet, parseGMPetSpecial(String(special)), () => 0)
            pet.colorful = palette
        } else if (special !== (pet.special ?? 0) || owns(changes, 'colorful'))
            applyGMPetAppearance(tables, pet, parseGMPetSpecial(String(special)), rng)
    }
    return genomeChanged
}
