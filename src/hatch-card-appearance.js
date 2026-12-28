import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { hatchStarPalettes, hatchVariantPool, hatchWeightedChoice, hatchRandom } from './hatch-effects.js'
import policy from '../configs/hatch-card-appearance-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const legacyModel = 'table-guaranteed-single-family-v1'
const model = 'local-equal-families-weighted-color-v1'
export function hasSpecialPetCardAppearance(config) {
    return config.StarColorProb !== 0 || config.StarColorParam !== '' || config.colorParam !== ''
}
function requirePolicy() {
    ensure(
        policy?.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.humanApproved === true &&
            policy.officiallyVerified === false &&
            typeof policy.enabled === 'boolean',
        'Malformed hatch card appearance policy',
        ErrorCode.GameConfig,
    )
    ensure(
        policy.enabled &&
            policy.model === 'equal-supported-families-then-weighted-color-v1' &&
            policy.guaranteedProbability === 10000 &&
            policy.selection === 'family-then-color' &&
            policy.familyWeights?.star === 5000 &&
            policy.familyWeights.variant === 5000 &&
            policy.singleFamily === 'use-the-only-supported-family-without-family-draw' &&
            policy.eligibility === 'current-species-models' &&
            policy.missing === 'reject-before-payment-without-species-reweighting' &&
            policy.preserveFlash === true &&
            policy.preserveExistingStar === true &&
            policy.randomness === 'independent-retained-egg-seed-per-species' &&
            policy.acceptedJobs === 'honor-sealed-plan',
        'Hatch card appearance policy is not implemented',
        ErrorCode.FunctionClosed,
    )
}
function weights(text) {
    ensure(typeof text === 'string', 'Malformed hatch card color weights', ErrorCode.GameConfig)
    const seen = new Set(),
        rows = []
    for (const part of text.split('|').filter(Boolean)) {
        ensure(/^\d+#\d+$/.test(part), 'Malformed hatch card color pair', ErrorCode.GameConfig)
        const [id, weight] = part.split('#').map(Number)
        ensure(
            uint(id) && id > 0 && uint(weight) && !seen.has(id),
            'Invalid hatch card color pair',
            ErrorCode.GameConfig,
        )
        seen.add(id)
        if (weight > 0) rows.push({ id, weight })
    }
    return rows
}
function supported(tables, petId, family) {
    const rows = family === 'star' ? hatchStarPalettes(tables, petId, true) : hatchVariantPool(tables, petId, true)
    return new Set(rows.map((row) => row.id))
}
export function planHatchCardAppearance(tables, card, petIds, seed) {
    const config = card.config
    if (!hasSpecialPetCardAppearance(config)) return null
    requirePolicy()
    ensure(
        config.StarColorProb === 10000,
        'Probabilistic special hatch card model is not recovered',
        ErrorCode.FunctionClosed,
    )
    ensure(
        typeof seed === 'string' && /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/.test(seed),
        'Invalid special hatch card seed',
        ErrorCode.GameConfig,
    )
    const star = weights(config.StarColorParam),
        variant = weights(config.colorParam),
        ids = [...new Set(petIds)].sort((a, b) => a - b)
    ensure(
        ids.length > 0 && ids.every((id) => uint(id) && id > 0),
        'Missing special hatch card species scope',
        ErrorCode.GameConfig,
    )
    const profiles = ids.map((petId) => {
        const starIds = supported(tables, petId, 'star'),
            variantIds = supported(tables, petId, 'variant'),
            stars = star.filter((row) => starIds.has(row.id)),
            variants = variant.filter((row) => variantIds.has(row.id))
        ensure(
            stars.length || variants.length,
            'Hatch card has no supported special appearance for a possible species',
            ErrorCode.FunctionClosed,
        )
        const options = [
                ...stars.map((row) => ({ ...row, family: 'star' })),
                ...variants.map((row) => ({ ...row, family: 'variant' })),
            ],
            rng = hatchRandom(seed + ':card-appearance:' + petId),
            family =
                stars.length && variants.length
                    ? hatchWeightedChoice(
                          [
                              { id: 'star', weight: policy.familyWeights.star },
                              { id: 'variant', weight: policy.familyWeights.variant },
                          ],
                          rng,
                          'card family',
                      )
                    : stars.length
                      ? 'star'
                      : 'variant',
            selectedId = hatchWeightedChoice(family === 'star' ? stars : variants, rng, 'card color')
        return {
            pet_id: petId,
            options,
            selected_family: family,
            selected_id: selectedId,
        }
    })
    return {
        version: 2,
        model,
        origin: 'LOCAL',
        policy_id: policy.model,
        item_id: card.item.id,
        source: {
            type: config.type,
            probability: config.StarColorProb,
            star: config.StarColorParam,
            variant: config.colorParam,
            family_weights: { ...policy.familyWeights },
        },
        profiles,
    }
}

// Capture and hatching share the same table weights, model eligibility and
// approved LOCAL family split. The old exports remain accepted-job compatible.
export { planHatchCardAppearance as planPetCardAppearance, applyHatchCardAppearance as applyPetCardAppearance }
export function applyHatchCardAppearance(tables, pet, plan, generationRevision) {
    ensure(
        ((plan?.version === 1 && plan.model === legacyModel) ||
            (plan?.version === 2 &&
                plan.origin === 'LOCAL' &&
                ((plan.model === model &&
                    plan.policy_id === 'equal-supported-families-then-weighted-color-v1' &&
                    plan.source?.family_weights?.star === 5000 &&
                    plan.source.family_weights.variant === 5000) ||
                    (plan.model === 'local-supported-weighted-v1' &&
                        plan.policy_id === 'supported-weighted-candidates-v1')))) &&
            uint(plan.item_id) &&
            plan.item_id > 0 &&
            plan.source?.probability === 10000 &&
            Array.isArray(plan.profiles),
        'Malformed special hatch card plan',
        ErrorCode.GameConfig,
    )
    ensure(
        plan.profiles.every((row) => uint(row?.pet_id) && row.pet_id > 0) &&
            new Set(plan.profiles.map((row) => row.pet_id)).size === plan.profiles.length,
        'Malformed special hatch card species scope',
        ErrorCode.GameConfig,
    )
    const profile = plan.profiles.find((row) => row.pet_id === pet.config_id),
        family = plan.version === 1 ? profile?.family : profile?.selected_family
    ensure(
        profile &&
            ['star', 'variant'].includes(family) &&
            uint(profile.selected_id) &&
            profile.selected_id > 0 &&
            Array.isArray(profile.options),
        'Missing or malformed special hatch card profile',
        ErrorCode.GameConfig,
    )
    const originals = new Map(
            ['star', 'variant'].map((kind) => [
                kind,
                new Map(weights(plan.source[kind]).map((row) => [row.id, row.weight])),
            ]),
        ),
        available = supported(tables, pet.config_id, family),
        seen = new Set()
    ensure(profile.options.length > 0, 'Empty accepted hatch card color weights', ErrorCode.GameConfig)
    for (const row of profile.options) {
        const kind = plan.version === 1 ? family : row?.family,
            key = kind + ':' + row?.id
        ensure(
            uint(row?.id) &&
                row.id > 0 &&
                uint(row.weight) &&
                row.weight > 0 &&
                originals.get(kind)?.get(row.id) === row.weight &&
                !seen.has(key),
            'Special hatch card profile does not match its accepted weights',
            ErrorCode.GameConfig,
        )
        seen.add(key)
    }
    ensure(
        seen.has(family + ':' + profile.selected_id),
        'Special hatch card selected color is outside its accepted pool',
        ErrorCode.GameConfig,
    )
    ensure(
        available.has(profile.selected_id),
        'Accepted hatch card appearance resource is unavailable',
        ErrorCode.FunctionClosed,
    )
    const before = { color: pet.color, colorful: pet.colorful, special: pet.special },
        flash = [2, 3, 5].includes(pet.special),
        alreadyStar = [4, 5].includes(pet.special)
    ensure(
        [before.color, before.colorful, before.special].every(uint) && before.special <= 5,
        'Malformed hatch pet appearance before card settlement',
        ErrorCode.GameConfig,
    )
    // A GM distribution is the final result. Keep the payment and its audit trail.
    if (!alreadyStar && !generationRevision) {
        pet.color = family === 'variant' ? profile.selected_id : 0
        pet.colorful = family === 'star' ? profile.selected_id : 0
        pet.special = family === 'star' ? (flash ? 5 : 4) : flash ? 3 : 1
    }
    return {
        model: plan.model,
        pet_id: pet.config_id,
        family,
        selected_id: profile.selected_id,
        kept_existing_star: alreadyStar,
        ...(generationRevision ? { generation_revision: generationRevision } : {}),
        before,
        after: { color: pet.color, colorful: pet.colorful, special: pet.special },
    }
}
