import { petView } from './roster-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { petGuidOwner, parsePetGuid } from './pet-guid.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const models = new WeakMap(),
    warnings = new Set()
function warn(state, reason) {
    const key = `${state.player?.basic_info?.id ?? 0}:${reason}`
    if (warnings.has(key)) return
    warnings.add(key)
    if (warnings.size > 256) warnings.delete(warnings.values().next().value)
    try {
        console.warn(
            '[pet-gene-progress] ' +
                JSON.stringify({ reason, action: 'preserve-roster-exclude-unproven-contribution' }),
        )
    } catch {
        /* Optional statistics preserve the original operation. */
    }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const maximum = Number(tables.get('game').find((r) => r.title === 'PET_DNA_MAX_NUM')?.value),
        rows = tables.get('pet_dna'),
        dna = new Map(rows.map((r) => [r.id, r]))
    ensure(
        positive(maximum) && dna.size > 0 && dna.size === rows.length && [...dna.keys()].every(positive),
        'Invalid gene count progress catalogue',
        ErrorCode.GameConfig,
    )
    const rarities = new Set([...dna.values()].map((r) => r.rarity))
    ensure([...rarities].every(positive), 'Invalid gene rarity catalogue', ErrorCode.GameConfig)
    const result = { maximum, dna, rarities }
    models.set(tables, result)
    return result
}
export function petGeneProgressRule(tables, tokens) {
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 4 ||
        !tokens.every(uint) ||
        tokens[0] !== 15044 ||
        !tokens[2] ||
        !tokens[3] ||
        tables.find('common_condition', 15044)?.name !== 'CatchKiboGene'
    )
        return false
    const data = model(tables)
    return tokens[2] <= data.maximum && (tokens[1] === 0 || data.rarities.has(tokens[1]))
}
function geneFacts(tables, state) {
    const data = model(tables),
        owner = petGuidOwner(state),
        transient = new Set(),
        profiles = [
            state.trialGroup?.pets,
            state.cultTrial?.pets,
            state.abyssRun?.pets,
            Object.values(state.kiboDuelTrialProfiles ?? {}),
        ]
    for (const list of profiles) {
        if (list === undefined) continue
        if (!Array.isArray(list)) {
            warn(state, 'unverified-temporary-roster')
            return null
        }
        for (const pet of list)
            if (pet?.guid !== undefined) {
                try {
                    transient.add(parsePetGuid(pet.guid).guid)
                } catch {
                    warn(state, 'invalid-temporary-identity')
                    return null
                }
            }
    }
    if (!Array.isArray(petView(state) ?? [])) {
        warn(state, 'invalid-owned-roster')
        return null
    }
    const seen = new Set(),
        result = new Map()
    for (const pet of petView(state) ?? []) {
        if (!pet || typeof pet !== 'object' || Array.isArray(pet)) {
            warn(state, 'invalid-owned-record')
            continue
        }
        if (pet.trial || pet.trail || pet.is_trial || pet.abyss || ![undefined, 0, 1].includes(pet.type)) continue
        let identity
        try {
            identity = parsePetGuid(pet.guid)
        } catch {
            warn(state, 'invalid-owned-identity')
            continue
        }
        if (
            identity.type !== 2 ||
            identity.ownerId !== owner ||
            !identity.index ||
            String(pet.guid) !== identity.guid ||
            transient.has(identity.guid)
        )
            continue
        if (seen.has(identity.guid)) {
            result.delete(identity.guid)
            warn(state, 'duplicate-owned-identity')
            continue
        }
        seen.add(identity.guid)
        if (!tables.find('pet', pet.config_id)) {
            warn(state, 'unavailable-pet-definition')
            continue
        }
        const genes = pet.gene_infos ?? [],
            positions = new Set(),
            counts = new Map()
        if (
            !Array.isArray(genes) ||
            genes.length > data.maximum ||
            !genes.every((gene) => {
                if (
                    !gene ||
                    !positive(gene.pos) ||
                    gene.pos > data.maximum ||
                    positions.has(gene.pos) ||
                    !positive(gene.gene_lv) ||
                    !data.dna.has(gene.gene_id) ||
                    !tables.find('skill', gene.gene_id)
                )
                    return false
                positions.add(gene.pos)
                const rarity = data.dna.get(gene.gene_id).rarity
                counts.set(rarity, (counts.get(rarity) ?? 0) + 1)
                return true
            })
        ) {
            warn(state, 'unverified-gene-layout')
            continue
        }
        // Carrying is a stored-slot property, independent of the active skill
        // unlock level. A quality selector names its category, not a floor;
        // rarity6 is a separate current UI category, not an inferred gold.
        counts.set(0, genes.length)
        result.set(identity.guid, counts)
    }
    return [...result.values()]
}
export function petGeneProgressValue(tables, state, tokens, facts = new Map()) {
    if (!petGeneProgressRule(tables, tokens)) return null
    const key = 'current-permanent-pet-gene-counts'
    if (!facts.has(key)) facts.set(key, geneFacts(tables, state))
    const rows = facts.get(key)
    return rows === null ? null : rows.filter((counts) => (counts.get(tokens[1]) ?? 0) >= tokens[2]).length
}
