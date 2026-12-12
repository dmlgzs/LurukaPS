import { randomInt } from 'node:crypto'
import policy from '../configs/pet-birth-gene-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const caches = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0
export const isFlashBirth = (pet) => [2, 3, 5].includes(pet?.special ?? 0)
function data(tables) {
    if (caches.has(tables)) return caches.get(tables)
    ensure(
        policy.flash?.enabled === true &&
            policy.flash.approved === true &&
            policy.flash.countSource === 'PET_DNA_FLASH_NUM' &&
            policy.flash.placement === 'replace-last-ordinary-within-count' &&
            policy.flash.candidates === 'species-specialDna-equal-declared-candidates' &&
            policy.flash.marker === 'ur_pos' &&
            policy.flash.existing === 'retain-explicit-UR-and-mark' &&
            policy.flash.missing === 'preserve-birth-diagnose-unconfigured-species',
        'Flash birth gene policy is unavailable',
        ErrorCode.FunctionClosed,
    )
    const row = tables.get('game').find((r) => r.title === policy.flash.countSource),
        count = Number(row?.value),
        maximum = Number(tables.get('game').find((r) => r.title === 'PET_DNA_MAX_NUM')?.value)
    ensure(row, 'Flash birth gene count configuration is unavailable', ErrorCode.GeneConfIsNull)
    ensure(
        row?.type === 'int' && positive(count) && positive(maximum) && count <= maximum,
        'Malformed flash birth gene limits',
        ErrorCode.GameConfig,
    )
    // Current wire carries one protected slot, not a list of independently
    // protected genes. Other models require an explicit wire interpretation.
    ensure(count === 1, 'Multiple protected birth genes are not implemented', ErrorCode.FunctionClosed)
    const result = {
        count,
        maximum,
        models: new Map(),
        levels: new Set(
            tables
                .get('skill_level')
                .filter((r) => r.level === 1)
                .map((r) => r.skillId),
        ),
    }
    caches.set(tables, result)
    return result
}
function layout(tables, pet) {
    ensure(Array.isArray(pet.gene_infos), 'Flash birth gene layout is unavailable', ErrorCode.GameConfig)
    return pet.gene_infos.map((row, i) => {
        ensure(row?.pos === i + 1 && positive(row.gene_lv), 'Malformed flash birth gene position', ErrorCode.GameConfig)
        const dna = tables.find('pet_dna', row.gene_id)
        ensure(dna, 'Flash birth gene definition is unavailable', ErrorCode.GeneConfIsNull)
        return { row, dna }
    })
}
function rare(row) {
    return row.dna.talentDnaType === 2 && row.dna.rarity === 6
}
export function pendingFlashBirthGenes(tables, pet) {
    if (!isFlashBirth(pet)) return false
    const model = data(tables),
        genes = layout(tables, pet),
        marked = genes.find((r) => r.row.pos === pet.ur_pos)
    return genes.filter(rare).length < model.count || !marked || !rare(marked)
}
export function flashBirthGeneModel(tables, configId) {
    const index = data(tables)
    if (index.models.has(configId)) return index.models.get(configId)
    const config = tables.find('pet', configId)
    ensure(config, 'Flash species configuration is unavailable', ErrorCode.PetConfNotExist)
    ensure(typeof config.specialDna === 'string', 'Malformed flash species candidate list', ErrorCode.GameConfig)
    const ids = config.specialDna.split('|').filter(Boolean).map(Number)
    ensure(
        new Set(ids).size === ids.length && ids.every(positive),
        'Malformed flash gene candidates',
        ErrorCode.GameConfig,
    )
    const candidates = ids.map((id) => {
        const dna = tables.find('pet_dna', id)
        ensure(
            dna && tables.find('skill', id) && index.levels.has(id),
            'Flash gene definition is unavailable',
            ErrorCode.GeneConfIsNull,
        )
        ensure(
            dna.rarity === 6 && dna.talentDnaType === 2,
            'Species flash candidates have an unsupported kind',
            ErrorCode.FunctionClosed,
        )
        return id
    })
    const result = { count: index.count, maximum: index.maximum, candidates }
    index.models.set(configId, result)
    return result
}
// Birth boundary only: never run this as a login repair or an appearance-only
// editor for existing trained pets. Caller recalculates grade before publishing.
export function finalizeFlashBirthGenes(tables, pet, { rng = randomInt, fixed = false } = {}) {
    if (!isFlashBirth(pet)) return null
    const index = data(tables),
        genes = layout(tables, pet),
        existing = genes.filter(rare)
    ensure(genes.length <= index.maximum, 'Flash birth exceeds gene capacity', ErrorCode.GameConfig)
    const kept = existing.find((r) => r.row.pos === pet.ur_pos) ?? existing[0]
    if (kept) {
        const changed = pet.ur_pos !== kept.row.pos
        pet.ur_pos = kept.row.pos
        return {
            version: 1,
            count: index.count,
            position: pet.ur_pos,
            gene_id: kept.row.gene_id,
            replaced: false,
            changed,
        }
    }
    ensure(!fixed, 'Fixed flash template has no declared flash gene', ErrorCode.FunctionClosed)
    const model = flashBirthGeneModel(tables, pet.config_id)
    if (!model.candidates.length) {
        if (!warned.has(pet.config_id)) {
            warned.add(pet.config_id)
            try {
                console.warn(
                    '[pet-flash-birth]',
                    JSON.stringify({
                        species: pet.config_id,
                        reason: 'unconfigured-specialDna',
                        action: 'preserve-birth-no-invented-UR',
                    }),
                )
            } catch {
                /* Optional diagnostics cannot block the original birth. */
            }
        }
        return { version: 1, applied: false, reason: 'unconfigured-specialDna' }
    }
    const target = genes.findLast((r) => r.dna.talentDnaType === 2 && !rare(r))
    ensure(target, 'Flash guarantee has no ordinary slot within the configured count', ErrorCode.FunctionClosed)
    const available = model.candidates.filter((id) => !pet.gene_infos.some((row) => row.gene_id === id))
    ensure(available.length, 'No available species flash gene candidate', ErrorCode.GeneConfIsNull)
    const roll = rng(available.length)
    ensure(uint(roll) && roll < available.length, 'Invalid flash gene random result', ErrorCode.GameConfig)
    const gene_id = available[roll],
        next = pet.gene_infos.map((row) =>
            row.pos === target.row.pos ? { pos: row.pos, gene_id, gene_lv: 1 } : { ...row },
        )
    pet.gene_infos = next
    pet.ur_pos = target.row.pos
    return {
        version: 1,
        count: model.count,
        position: pet.ur_pos,
        gene_id,
        replaced: true,
        previous_id: target.row.gene_id,
        changed: true,
    }
}
