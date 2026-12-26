import { markAchievementSource } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import policy from '../configs/capture-talent-progress-policy.json' with { type: 'json' }
import { captureAppearanceSnapshot, incrementSpecialClasses } from './capture-appearance-snapshot.js'

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const guid = (value) => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && BigInt(value) <= 0xffffffffffffffffn
const models = new WeakMap()
const empty = Object.freeze({ version: 1, revision: 0, captures: Object.freeze({}) })

function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const constants = new Map(tables.get('game').map((row) => [row.title, row]))
    const integer = (title) => {
        const row = constants.get(title)
        ensure(
            row?.type === 'int' && /^-?\d+$/.test(row.value),
            'Capture potential constant is malformed',
            ErrorCode.GameConfig,
        )
        const value = Number(row.value)
        ensure(Number.isSafeInteger(value), 'Capture potential constant exceeds integer range', ErrorCode.GameConfig)
        return value
    }
    const weights = (title) => {
        const row = constants.get(title)
        ensure(row?.type === 'list<list<int>>', 'Capture potential weights are missing', ErrorCode.GameConfig)
        const parts = String(row.value)
            .split('|')
            .map((part) => part.split('#').map(Number))
        ensure(
            parts.length === 2 &&
                parts[0].length > 0 &&
                parts[0].length === parts[1].length &&
                parts.flat().every(Number.isSafeInteger) &&
                parts[1].every((value) => value >= 0) &&
                parts[0].every((value, index) => index === 0 || value > parts[0][index - 1]),
            'Capture potential weight shape is malformed',
            ErrorCode.GameConfig,
        )
        return parts
    }
    const attributes = tables.get('pet_learningenum').map((row) => row.attributeEnum)
    const tiers = tables
        .get('pet_talent')
        .map((row) => ({ id: row.id, range: String(row.grade).split('|').map(Number) }))
    ensure(
        attributes.length === 6 && attributes.every(positive) && new Set(attributes).size === attributes.length,
        'Capture six-dimension configuration is malformed',
        ErrorCode.GameConfig,
    )
    ensure(
        tiers.length > 0 &&
            new Set(tiers.map((row) => row.id)).size === tiers.length &&
            tiers.every(
                (row) =>
                    positive(row.id) &&
                    row.range.length === 2 &&
                    row.range.every(Number.isSafeInteger) &&
                    row.range[0] <= row.range[1],
            ) &&
            tiers.every((a, index) =>
                tiers.every((b, other) => index === other || a.range[1] < b.range[0] || b.range[1] < a.range[0]),
            ),
        'Capture potential tier configuration is malformed',
        ErrorCode.GameConfig,
    )
    const levels = new Map(attributes.map((id, i) => [id, { bit: 1 << i, allowed: new Set() }]))
    for (const row of tables.get('pet_talent_upgrade')) levels.get(row.attrId)?.allowed.add(row.level)
    const value = {
        attributes,
        levels,
        recommendations: new WeakMap(),
        tiers,
        average: integer('KIBO_AVERAGE_POTENTIAL_LEVEL'),
        minimum: integer('KIBO_MIN_POTENTIAL_LEVEL'),
        main: weights('ARRAY_MAIN_POTENTIAL_WEIGHT'),
        second: weights('ARRAY_SECOND_POTENTIAL_WEIGHT'),
        only: weights('ARRAY_ONLY_POTENTIAL_WEIGHT'),
    }
    models.set(tables, value)
    return value
}

// Current petState.lua uses effective comprehension.level, not init_level,
// pet.grade, species rarity, evolution stars, home talents or gene rarity.
function recommendedAttributes(rules, species) {
    const saved = rules.recommendations.get(species)
    if (saved && saved.text === species.attrRecommend) return saved.ids
    const ids = String(species.attrRecommend || '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    ensure(
        new Set(ids).size === ids.length && ids.every((id) => rules.levels.has(id)),
        'Captured pet recommended dimensions are malformed',
        ErrorCode.GameConfig,
    )
    rules.recommendations.set(species, { text: species.attrRecommend, ids })
    return ids
}
function weight(level, config) {
    return config[1][config[0].findIndex((upper) => level <= upper)] ?? config[1].at(-1)
}
function calculateTalent(tables, pet) {
    const rules = model(tables),
        species = tables.find('pet', pet.config_id)
    ensure(
        species && Array.isArray(pet.comprehension),
        'Captured pet potential profile is unavailable',
        ErrorCode.GameConfig,
    )
    const recommended = recommendedAttributes(rules, species)
    ensure(
        pet.comprehension.length === rules.attributes.length,
        'Captured pet potential levels are malformed',
        ErrorCode.GameConfig,
    )
    let total = 0,
        seen = 0
    for (const row of pet.comprehension) {
        const id = row?.attr_id,
            level = row?.level
        const dimension = rules.levels.get(id)
        ensure(
            positive(level) && dimension?.allowed.has(level) && !(seen & dimension.bit),
            'Captured pet potential levels are malformed',
            ErrorCode.GameConfig,
        )
        seen |= dimension.bit
        total +=
            id === recommended[0]
                ? (level - rules.average) * weight(level, recommended.length === 1 ? rules.only : rules.main)
                : id === recommended[1]
                  ? (level - rules.average) * weight(level, rules.second)
                  : Math.max(level - rules.average, rules.minimum)
    }
    ensure(Number.isSafeInteger(total), 'Captured pet potential score exceeds integer range', ErrorCode.GameConfig)
    const tier = rules.tiers.find((row) => total >= row.range[0] && total <= row.range[1])
    ensure(tier, 'Captured pet potential tier is unavailable', ErrorCode.GameConfig)
    return { rules, recommended, tier, total }
}
// Read-only condition inputs need only the current tier, not detached capture
// history. Both readers retain the same validation and six-dimension formula.
export function captureTalentTier(tables, pet) {
    return calculateTalent(tables, pet).tier.id
}
export function captureTalentSnapshot(tables, pet) {
    const { rules, recommended, tier, total } = calculateTalent(tables, pet)
    return {
        talent_id: tier.id,
        total_iv: total,
        tier_range: [...tier.range],
        attr_recommend: [...recommended],
        comprehension: structuredClone(pet.comprehension),
        formula: {
            average: rules.average,
            minimum: rules.minimum,
            main: structuredClone(rules.main),
            second: structuredClone(rules.second),
            only: structuredClone(rules.only),
        },
    }
}

export function captureTalentFacts(state) {
    const value = state.captureTalentProgress
    if (value === undefined) return empty
    ensure(
        object(value) && value.version === 1 && uint(value.revision) && object(value.captures),
        'Malformed captured potential facts',
        ErrorCode.GameConfig,
    )
    ensure(
        Object.entries(value.captures).every(
            ([id, row]) =>
                guid(id) &&
                object(row) &&
                row.pet_guid === id &&
                positive(row.pet_id) &&
                guid(row.target_id) &&
                positive(row.map_id) &&
                uint(row.captured_at) &&
                positive(row.talent_id) &&
                Number.isSafeInteger(row.total_iv) &&
                Array.isArray(row.comprehension) &&
                row.comprehension.length === 6 &&
                new Set(row.comprehension.map((r) => r?.attr_id)).size === 6 &&
                row.comprehension.every((r) => object(r) && positive(r.attr_id) && positive(r.level)) &&
                Array.isArray(row.tier_range) &&
                row.tier_range.length === 2 &&
                row.tier_range.every(Number.isSafeInteger) &&
                row.total_iv >= row.tier_range[0] &&
                row.total_iv <= row.tier_range[1],
        ) && value.revision === Object.keys(value.captures).length,
        'Malformed captured potential receipt',
        ErrorCode.GameConfig,
    )
    return value
}

// Only the validated first-success CatchPet leaf calls this. It never scans
// current pets or old catch receipts to manufacture an earlier talent fact.
export function recordCaptureTalent(c, pet, targetId) {
    const id = String(targetId),
        receipt = c.state.petCaptureResults?.[id]
    ensure(
        guid(id) &&
            guid(pet?.guid) &&
            c.state.pets?.includes(pet) &&
            receipt?.guid === pet.guid &&
            receipt.pet_id === pet.config_id &&
            receipt.map_id === c.state.world.map_id &&
            receipt.time === c.now &&
            uint(c.now),
        'Capture potential has no matching successful source',
        ErrorCode.GameConfig,
    )
    const previous = captureTalentFacts(c.state),
        old = previous.captures[pet.guid]
    if (old) {
        ensure(
            old.target_id === id &&
                old.pet_id === receipt.pet_id &&
                old.map_id === receipt.map_id &&
                old.captured_at === receipt.time,
            'Captured potential identity conflicts with its source',
            ErrorCode.GameConfig,
        )
        return false
    }
    ensure(previous.revision < 0xffffffff, 'Capture potential history is full', ErrorCode.GameConfig)
    const family = c.tables.get('pet_rank').find((row) => row.petId === pet.config_id)?.petGroup
    const appearance = captureAppearanceSnapshot(pet)
    const fact = {
        pet_guid: pet.guid,
        pet_id: receipt.pet_id,
        // Optional current-table family snapshot for cumulative captures. Old
        // sealed receipts remain readable; missing family data must not reject
        // an otherwise valid catch or fabricate a group from a display name.
        ...(positive(family) ? { family_id: family } : {}),
        target_id: id,
        map_id: receipt.map_id,
        captured_at: receipt.time,
        capture_scope: structuredClone(receipt.capture_scope ?? null),
        ...captureTalentSnapshot(c.tables, pet),
        ...(appearance ? { appearance } : {}),
    }
    markAchievementSource(c.state, 'capture-talent')
    c.state.captureTalentProgress = {
        version: 1,
        revision: previous.revision + 1,
        captures: { ...previous.captures, [pet.guid]: fact },
    }
    return true
}

// Current text names tiers but does not say "or above". Exact comparison is
// the user's explicit LOCAL choice, not a restored official backend formula.
export function captureTalentExactCount(state, talentId) {
    ensure(positive(talentId), 'Invalid captured potential tier', ErrorCode.GameConfig)
    return Object.values(captureTalentFacts(state).captures).filter((row) => row.talent_id === talentId).length
}
export function captureTalentProgressRule(tables, tokens) {
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.officiallyVerified === false &&
            policy.history === 'successful-capture-snapshot-only',
        'Captured potential policy is malformed',
        ErrorCode.GameConfig,
    )
    ensure(
        policy.comparison === 'exact-tier',
        'Captured potential comparison is not implemented',
        ErrorCode.FunctionClosed,
    )
    if (Array.isArray(tokens) && tokens[0] === 10243)
        return (
            policy.specialCapture?.condition === 10243 &&
            policy.specialCapture.comparison === 'base-and-mixed-classes' &&
            tokens.length === 5 &&
            tokens.every(uint) &&
            [1, 2, 3, 4, 5].includes(tokens[1]) &&
            tokens[2] === 0 &&
            tokens[3] === 0 &&
            positive(tokens[4]) &&
            tables.find('common_condition', 10243)?.name === 'PetSpecialCatch' &&
            tables.find('common_condition', 10243)?.type === 0
        )
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === 15040 &&
        [4, 5, 6].includes(tokens[1]) &&
        positive(tokens[2]) &&
        tables.find('common_condition', 15040)?.name === 'LinkKiboTalentLevel' &&
        !!tables.find('pet_talent', tokens[1])
    )
}
export function captureTalentProgressValue(tables, state, tokens, facts = new Map()) {
    if (!captureTalentProgressRule(tables, tokens)) return null
    const key = 'capture:committed-talent-and-appearance'
    if (!facts.has(key)) {
        const talent = new Map(),
            appearance = Array(6).fill(0)
        for (const row of Object.values(captureTalentFacts(state).captures)) {
            talent.set(row.talent_id, (talent.get(row.talent_id) ?? 0) + 1)
            if (row.appearance?.version !== 1) continue
            const saved = captureAppearanceSnapshot({ ...row.appearance, config_id: row.pet_id })
            if (!saved || !saved.special) continue
            incrementSpecialClasses(appearance, saved.special)
        }
        facts.set(key, { talent, appearance })
    }
    return tokens[0] === 10243 ? facts.get(key).appearance[tokens[1]] : (facts.get(key).talent.get(tokens[1]) ?? 0)
}
