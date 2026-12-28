import { randomInt } from 'node:crypto'
import policy from '../configs/pet-birth-gene-policy.json' with { type: 'json' }
import { skillLevelIndex } from './skill-level-index.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const caches = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0
function weights(text, label) {
    ensure(typeof text === 'string' && text.length, 'Missing birth gene weights: ' + label, ErrorCode.GameConfig)
    const seen = new Set()
    return text.split('|').map((token) => {
        const [a, b, ...extra] = token.split('#'),
            value = Number(a),
            weight = Number(b)
        ensure(
            !extra.length && /^\d+$/.test(a) && /^\d+$/.test(b) && uint(value) && uint(weight) && !seen.has(value),
            'Malformed birth gene weights: ' + label,
            ErrorCode.GameConfig,
        )
        seen.add(value)
        return { value, weight }
    })
}
function index(tables) {
    if (caches.has(tables)) return caches.get(tables)
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.approved === true &&
            policy.count === 'builder-geneNum-ordinary-plus-one-species-innate' &&
            policy.selection === 'quality-then-pool-relative-weights-without-replacement' &&
            policy.emptyQuality === 'exclude-and-renormalize',
        'Birth gene policy is not supported',
        ErrorCode.FunctionClosed,
    )
    const unique = (name, key) => {
        const result = new Map()
        for (const row of tables.get(name)) {
            ensure(
                positive(row[key]) && !result.has(row[key]),
                'Malformed birth gene index: ' + name,
                ErrorCode.GameConfig,
            )
            result.set(row[key], row)
        }
        return result
    }
    const data = {
        dna: unique('pet_dna', 'id'),
        rules: unique('pet_builder_rule', 'id'),
        builders: unique('pet_builder', 'ID'),
        pools: unique('pet_dnapool', 'id'),
        groups: new Map(),
        models: new Map(),
        levels: skillLevelIndex(tables).get(1) ?? new Map(),
        maximum: Number(tables.get('game').find((r) => r.title === 'PET_DNA_MAX_NUM')?.value),
    }
    ensure(positive(data.maximum), 'Missing birth gene capacity', ErrorCode.GameConfig)
    for (const row of data.pools.values()) {
        ensure(
            positive(row.dnaGroup) && uint(row.weight) && data.dna.get(row.dna)?.talentDnaType === row.talentDnaType,
            'Malformed birth gene pool reference',
            ErrorCode.GameConfig,
        )
        if (!data.groups.has(row.dnaGroup)) data.groups.set(row.dnaGroup, [])
        data.groups.get(row.dnaGroup).push(row)
    }
    caches.set(tables, data)
    return data
}
export function birthGenePoolIds(value) {
    const tokens = Array.isArray(value) ? value.map(String) : String(value ?? '').split('|')
    ensure(
        tokens.length && tokens.every((v) => /^\d+$/.test(v) && positive(Number(v))),
        'Malformed birth gene pool list',
        ErrorCode.GameConfig,
    )
    return [...new Set(tokens.map(Number))]
}
export function birthGeneModel(tables, config, ruleId = 1001, declaredPools) {
    const data = index(tables),
        rule = data.rules.get(ruleId),
        builder = rule && data.builders.get(rule.petBuilderId)
    ensure(rule && builder, 'Birth gene builder is unavailable', ErrorCode.GeneConfIsNull)
    const poolIds = birthGenePoolIds(declaredPools ?? rule.petDnaPoolId),
        key = `${config.id}:${ruleId}:${poolIds.join('|')}`
    if (data.models.has(key)) return data.models.get(key)
    const rows = new Map()
    for (const id of poolIds) {
        // Current CollectGeneIdsFromDnaPoolList resolves an exact row first,
        // otherwise every row in dnaGroup. Do not confuse either with a gene ID.
        const members = data.pools.has(id) ? [data.pools.get(id)] : data.groups.get(id)
        ensure(members?.length, 'Birth gene pool is unavailable', ErrorCode.GeneConfIsNull)
        for (const row of members) rows.set(row.id, row)
    }
    const pool = new Map()
    for (const row of rows.values()) {
        ensure(
            tables.find('skill', row.dna) && data.levels.has(row.dna),
            'Birth gene skill is unavailable',
            ErrorCode.GeneConfIsNull,
        )
        const previous = pool.get(row.dna)
        pool.set(row.dna, { ...data.dna.get(row.dna), weight: (previous?.weight ?? 0) + row.weight })
    }
    const innateIds = String(config.petTalentDna ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    ensure(
        new Set(innateIds).size === innateIds.length &&
            innateIds.every((id) => positive(id) && data.dna.get(id)?.talentDnaType === 1),
        'Malformed species innate gene list',
        ErrorCode.GameConfig,
    )
    const innate = innateIds.map((id) => pool.get(id)).filter((row) => row?.weight > 0),
        ordinary = [...pool.values()].filter((row) => row.talentDnaType === 2 && row.weight > 0),
        counts = weights(builder.geneNum, 'geneNum').filter((row) => row.weight > 0),
        innateQuality = weights(builder.talentdnaQuality, 'talentdnaQuality'),
        quality = weights(builder.geneQuality, 'geneQuality'),
        rare = weights(builder.geneRare, 'geneRare')
    ensure(
        !rare.some((row) => row.value !== 0 && row.weight > 0),
        'Rare birth gene generation needs a separate model',
        ErrorCode.FunctionClosed,
    )
    ensure(
        !rule.petDnaElitePoolId && !rule.petDnaMutation,
        'Special birth gene builder needs a separate model',
        ErrorCode.FunctionClosed,
    )
    ensure(
        counts.length && counts.every((row) => row.value + (innate.length ? 1 : 0) <= data.maximum),
        'Birth gene count exceeds capacity',
        ErrorCode.GameConfig,
    )
    ensure(
        !innateIds.length || innate.length,
        'Species innate genes are not in the selected pool',
        ErrorCode.GeneConfIsNull,
    )
    if (!innateIds.length && !warned.has(config.id)) {
        warned.add(config.id)
        console.warn(
            '[pet-birth-genes]',
            JSON.stringify({
                species: config.id,
                reason: 'no-species-innate-candidates',
                action: 'ordinary-only-no-invented-innate',
            }),
        )
    }
    const model = { ruleId, poolIds, counts, innate, innateQuality, ordinary, quality, maximum: data.maximum }
    data.models.set(key, model)
    return model
}
function pick(rng, values) {
    const total = values.reduce((n, row) => n + row.weight, 0)
    ensure(positive(total), 'No legal birth gene candidates', ErrorCode.GameConfig)
    let roll = rng(total)
    ensure(uint(roll) && roll < total, 'Invalid birth gene random result', ErrorCode.GameConfig)
    for (const row of values) {
        if (roll < row.weight) return row
        roll -= row.weight
    }
    ensure(false, 'Birth gene weights did not select a candidate', ErrorCode.GameConfig)
}
function gene(rng, quality, pool, used, minimum = 0) {
    const buckets = quality
        .filter((row) => row.weight > 0)
        .map((row) => ({
            ...row,
            choices: pool.filter((candidate) => candidate.rarity === row.value && !used.has(candidate.id)),
        }))
        .filter((row) => row.choices.length)
    const floor = minimum ? Math.min(minimum, Math.max(...buckets.map(row => row.value))) : 0
    const selected = pick(rng, pick(rng, buckets.filter(row => row.value >= floor)).choices)
    used.add(selected.id)
    return selected.id
}
export function initialPetGenes(tables, config, ruleId = 1001, rng = randomInt, poolIds, tuning) {
    const model = birthGeneModel(tables, config, ruleId, poolIds),
        used = new Set(),
        ids = []
    if (model.innate.length) ids.push(gene(rng, model.innateQuality, model.innate, used, tuning?.geneQuality))
    let count = pick(rng, model.counts).value
    if (tuning?.geneCount > ids.length + count) {
        // Keep the species innate slot and distinct legal ordinary genes. UR is handled separately.
        const legal = new Set(model.quality.filter(q => q.weight > 0).map(q => q.value))
        const capacity = model.ordinary.filter(row => legal.has(row.rarity)).length
        count = Math.min(model.maximum - ids.length, capacity, tuning.geneCount - ids.length)
    }
    for (let i = 0; i < count; i++) ids.push(gene(rng, model.quality, model.ordinary, used, tuning?.geneQuality))
    return ids.map((gene_id, index) => ({ pos: index + 1, gene_id, gene_lv: 1 }))
}
export function compatibleBirthGenes(tables, config, genes, ruleId, poolIds) {
    const model = birthGeneModel(tables, config, ruleId, poolIds),
        innate = model.innate.length ? 1 : 0
    if (
        !Array.isArray(genes) ||
        !model.counts.some((row) => row.value === genes.length - innate) ||
        new Set(genes.map((row) => row.gene_id)).size !== genes.length
    )
        return false
    return genes.every(
        (row, i) =>
            row.pos === i + 1 &&
            row.gene_lv === 1 &&
            (i < innate ? model.innate : model.ordinary).some(
                (candidate) =>
                    candidate.id === row.gene_id &&
                    (i < innate ? model.innateQuality : model.quality).some(
                        (q) => q.value === candidate.rarity && q.weight > 0,
                    ),
            ),
    )
}
