import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff

// Like TDProductsMultiQualityTable.EnsureProductIdCacheParsed, resolve
// both directions once per table provider. Ordinary production must not
// require the food catalogue or the material groups of unrelated recipes.
const indexes = new WeakMap()
export function cookingProductIndex(tables) {
    const cached = indexes.get(tables)
    if (cached) return cached
    const recipes = new Map(),
        byProduct = new Map()
    let grouped
    const source = tables.get('products_multi_quality')
    ensure(Array.isArray(source), 'Cooking quality catalogue unavailable', ErrorCode.GameConfig)
    for (const row of source) {
        ensure(
            positive(row?.id) && !recipes.has(row.id),
            'Duplicate or invalid cooking quality row',
            ErrorCode.GameConfig,
        )
        const text = row.productId,
            current = typeof text === 'string'
        grouped ??= current
        ensure(
            current === grouped && (current ? /^\d+#\d+(\|\d+#\d+)*$/.test(text) : positive(text)),
            'Mixed or malformed cooking quality schemas',
            ErrorCode.GameConfig,
        )
        const variants = current
            ? text.split('|').map((pair) => pair.split('#').map(Number))
            : [[row.productRarity, text]]
        const grades = new Set()
        for (const [grade, id] of variants) {
            ensure(
                Number.isSafeInteger(grade) &&
                    grade >= 0 &&
                    grade <= 0xffffffff &&
                    !grades.has(grade) &&
                    positive(id) &&
                    !byProduct.has(id),
                'Duplicate or invalid cooking quality variant',
                ErrorCode.GameConfig,
            )
            grades.add(grade)
            byProduct.set(id, row)
        }
        recipes.set(row.id, { row, variants })
    }
    const index = { recipes, byProduct, grouped }
    indexes.set(tables, index)
    return index
}
const outputs = new WeakMap()
export function cookingOutputCatalogue(tables) {
    const cached = outputs.get(tables)
    if (cached) return cached
    const { grouped, recipes } = cookingProductIndex(tables)
    ensure(recipes.size > 0, 'Cooking quality catalogue is empty', ErrorCode.GameConfig)
    const legacy = !grouped
    const foods = new Set(),
        legacyGroups = new Set(),
        outputGroups = new Map(),
        nonCookingOutputs = new Set(),
        recipeOutputs = new Map()
    for (const row of tables.get('food')) {
        ensure(row && positive(row.id) && !foods.has(row.id), 'Malformed cooking food catalogue', ErrorCode.GameConfig)
        foods.add(row.id)
    }
    if (legacy)
        for (const row of tables.get('food_group')) {
            ensure(
                row && positive(row.id) && !legacyGroups.has(row.id),
                'Malformed cooking food group catalogue',
                ErrorCode.GameConfig,
            )
            legacyGroups.add(row.id)
        }
    for (const { row, variants } of recipes.values()) {
        if (grouped)
            ensure(
                typeof row.calculateNeedMaterial === 'string' && typeof row.uncalculateNeedMaterial === 'string',
                'Malformed cooking recipe group',
                ErrorCode.GameConfig,
            )
        const types = new Set()
        for (const [, productId] of variants) {
            const recipe = tables.find('products', productId),
                reward = typeof recipe?.rewardId === 'string' && /^3#([1-9]\d*)#1$/.exec(recipe.rewardId),
                outputId = reward ? Number(reward[1]) : null
            ensure(
                recipe && [2, 3].includes(recipe.type) && positive(outputId),
                'Cooking variant has no single common-item output',
                ErrorCode.GameConfig,
            )
            ensure(
                !outputGroups.has(outputId) && !nonCookingOutputs.has(outputId) && (grouped || outputId === row.id),
                'Cooking output is not uniquely classified',
                ErrorCode.GameConfig,
            )
            recipeOutputs.set(productId, outputId)
            types.add(recipe.type)
            if (recipe.type === 2) {
                nonCookingOutputs.add(outputId)
                continue
            }
            const groupId = grouped ? row.id : row.productGroup
            ensure(
                foods.has(outputId) && positive(groupId) && (grouped || legacyGroups.has(groupId)),
                'Cooking recipe output has no unique food group',
                ErrorCode.GameConfig,
            )
            outputGroups.set(outputId, groupId)
        }
        ensure(types.size === 1, 'Cooking group mixes processing and cooking recipes', ErrorCode.GameConfig)
    }
    for (const recipe of tables.get('products'))
        if (recipe.type === 3 && !recipe.notReleased)
            ensure(recipeOutputs.has(recipe.id), 'Current cooking output is not classified', ErrorCode.GameConfig)
    ensure(outputGroups.size > 0, 'Cooking variety catalogue is empty', ErrorCode.GameConfig)
    const result = {
        schema: grouped ? 'recipe-groups' : 'legacy-output-rows',
        groupSource: grouped ? 'products_multi_quality.id' : 'products_multi_quality.productGroup',
        outputGroups,
        nonCookingOutputs,
        recipeOutputs,
        groups: new Set(outputGroups.values()),
    }
    outputs.set(tables, result)
    return result
}
