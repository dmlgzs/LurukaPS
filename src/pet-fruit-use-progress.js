import { ErrorCode } from './error-codes.js'
import { petView } from './roster-draft.js'
import { ensure } from './handlers/common.js'
import { parsePetGuid, petGuidOwner } from './pet-guid.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const empty = Object.freeze({ version: 1, geneRarities: Object.freeze([]), potential: false, revision: 0 })
const models = new WeakMap()
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const geneRarities = new Set()
    for (const fruit of tables.get('pet_feed_item')) {
        if (fruit.type !== 3) continue
        const item = tables.find('common_item', fruit.id)
        ensure(
            item?.type === 322 && uint(item.rarity) && item.rarity > 0,
            'Gene fruit item quality mapping is invalid',
            ErrorCode.GameConfig,
        )
        geneRarities.add(item.rarity)
    }
    const result = { geneRarities }
    models.set(tables, result)
    return result
}
export function petFruitUseFacts(state) {
    const value = state.petFruitUseProgress
    if (value === undefined) return empty
    ensure(
        object(value) &&
            value.version === 1 &&
            Array.isArray(value.geneRarities) &&
            value.geneRarities.every((v) => uint(v) && v > 0) &&
            value.geneRarities.every((v, i, a) => i === 0 || v > a[i - 1]) &&
            typeof value.potential === 'boolean' &&
            value.revision === value.geneRarities.length + Number(value.potential),
        'Malformed successful pet fruit use history',
        ErrorCode.GameConfig,
    )
    return value
}
// Current goals all require one success. No per-packet/per-fruit counting
// policy is inferred for hypothetical larger backend thresholds.
export function petFruitUseRule(tables, tokens) {
    if (!Array.isArray(tokens) || !tokens.every(uint)) return false
    if (tokens[0] === 16016)
        return (
            tokens.length === 3 &&
            tokens[2] === 1 &&
            tables.find('common_condition', 16016)?.name === 'UseKiboGeneItem' &&
            (tokens[1] === 0 || model(tables).geneRarities.has(tokens[1]))
        )
    return (
        tokens.length === 4 &&
        tokens[0] === 2503 &&
        tokens[1] === 320 &&
        tokens[2] === 0 &&
        tokens[3] === 1 &&
        tables.find('common_condition', 2503)?.name === 'TaskUseItem'
    )
}
export function petFruitUseValue(tables, state, tokens) {
    if (!petFruitUseRule(tables, tokens)) return null
    const facts = petFruitUseFacts(state)
    return tokens[0] === 2503
        ? Number(facts.potential)
        : Number(tokens[1] === 0 ? facts.geneRarities.length > 0 : facts.geneRarities.includes(tokens[1]))
}
function permanentOwner(state, pet) {
    if (
        !petView(state).includes(pet) ||
        pet.trial ||
        pet.trail ||
        pet.is_trial ||
        pet.abyss ||
        ![undefined, 0, 1].includes(pet.type)
    )
        return false
    const id = parsePetGuid(pet.guid)
    return (
        id.type === 2 &&
        id.index > 0 &&
        id.ownerId === petGuidOwner(state) &&
        id.guid === String(pet.guid) &&
        ![
            state.trialGroup?.pets,
            state.cultTrial?.pets,
            state.abyssRun?.pets,
            Object.values(state.kiboDuelTrialProfiles ?? {}),
        ].some((list) => list?.some((row) => String(row.guid) === id.guid))
    )
}
// Called only after the real handler's plan, successful spend and saved pet
// mutation. Inventory/GM grants, static genes and already-capped training do not
// call this producer. Failed native-element fruit plans retain their old gate.
export function recordSuccessfulPetFruitUse(tables, state, pet, costs, family) {
    ensure(['gene', 'potential'].includes(family), 'Unknown pet fruit use source', ErrorCode.GameConfig)
    if (!permanentOwner(state, pet)) return false
    const previous = petFruitUseFacts(state),
        qualities = new Set(previous.geneRarities)
    ensure(costs instanceof Map && costs.size > 0, 'Pet fruit success has no consumed materials', ErrorCode.GameConfig)
    for (const [id, count] of costs) {
        const item = tables.find('common_item', id),
            fruit = tables.find('pet_feed_item', id)
        ensure(
            uint(count) &&
                count > 0 &&
                fruit?.type === (family === 'gene' ? 3 : 1) &&
                item?.type === (family === 'gene' ? 322 : 320),
            'Pet fruit success source differs from its definition',
            ErrorCode.GameConfig,
        )
        if (family === 'gene') {
            ensure(
                model(tables).geneRarities.has(item.rarity),
                'Pet fruit success quality is invalid',
                ErrorCode.GameConfig,
            )
            qualities.add(item.rarity)
        }
    }
    const geneRarities = [...qualities].sort((a, b) => a - b),
        potential = previous.potential || family === 'potential'
    const revision = geneRarities.length + Number(potential)
    if (revision === previous.revision) return false
    state.petFruitUseProgress = { version: 1, geneRarities, potential, revision }
    return true
}
