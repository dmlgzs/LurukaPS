import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { requirePetFeedable } from './pet-ability-decay.js'
import { petGrade } from './pets.js'
import { requireNoMutationPending } from './pet-mutation-state.js'
import { petGeneProjection } from './pet-gene-projection.js'
import { petGeneSlots } from './pet-gene-slots.js'
import { cooldownFruitItem } from './pet-cooldown-fruit.js'
function integerConstant(tables, title) {
    const n = Number(tables.get('game').find((r) => r.title === title)?.value)
    ensure(Number.isInteger(n) && n > 0, 'Invalid ' + title, ErrorCode.GameConfig)
    return n
}
export function planGeneFruit(tables, state, pet, r) {
    requireNoMutationPending(state, pet.guid)
    const fruit = tables.find('pet_feed_item', r.item_id)
    ensure(fruit, 'Pet feeding item does not exist', ErrorCode.PetFeedItemNotExist)
    ensure(fruit.type === 3, 'Item is not a gene fruit', ErrorCode.InvalidArgument)
    requirePetFeedable(tables, state, pet)
    ensure(fruit.isReuse === 0, 'Gene fruit reuse policy is unsupported', ErrorCode.FunctionClosed)
    const common = tables.find('common_item', r.item_id),
        dna = tables.find('pet_dna', fruit.dnaParam)
    ensure(common && dna, 'Gene fruit definition unavailable', ErrorCode.GeneConfIsNull)
    const projection = petGeneProjection(tables, fruit.dnaParam)
    ensure(projection.skillType === 2, 'Effect gene fruit is not supported', ErrorCode.FunctionClosed)
    const cooldown = projection.mode === 'element' && cooldownFruitItem(tables, pet, fruit.dnaParam) === r.item_id
    ensure(
        projection.mode === 'numeric' || cooldown,
        'Element-backed gene feeding requires live skill reconciliation',
        ErrorCode.FunctionClosed,
    )
    ensure(Array.isArray(pet.gene_infos ?? []), 'Invalid saved gene list', ErrorCode.GameConfig)
    ensure(
        Number.isInteger(pet.ur_pos ?? 0) && (pet.ur_pos ?? 0) >= 0,
        'Invalid marked gene position',
        ErrorCode.GameConfig,
    )
    const max = petGeneSlots(tables).maximum,
        same = integerConstant(tables, 'PET_SAME_DNA_NUM'),
        limit = integerConstant(tables, 'NESTCOOP_DEVIANT_PETDNA_LIMIT'),
        genes = (pet.gene_infos ?? []).map((g) => ({ ...g })).sort((a, b) => a.pos - b.pos)
    ensure(
        genes.length <= max &&
            genes.every(
                (g, i) =>
                    g.pos === i + 1 &&
                    tables.find('pet_dna', g.gene_id) &&
                    Number.isInteger(g.gene_lv) &&
                    g.gene_lv > 0,
            ),
        'Invalid saved gene layout',
        ErrorCode.GameConfig,
    )
    const slot = r.slot_pos ?? 0
    ensure(
        Number.isInteger(slot) && slot >= 0 && slot <= max,
        'Invalid gene replacement slot',
        ErrorCode.InvalidArgument,
    )
    let pos
    if (slot === 0) {
        ensure(genes.length < max, 'Gene slots are full; choose a replacement', ErrorCode.PetFeedItemParamIDError)
        pos = genes.length + 1
    } else {
        ensure(
            genes.length === max && genes.some((g) => g.pos === slot),
            'Explicit replacement requires a full gene list',
            ErrorCode.InvalidArgument,
        )
        const old = tables.find('pet_dna', genes[slot - 1].gene_id)
        ensure(
            !(slot === 1 && old.talentDnaType === 1),
            'Innate character gene cannot be replaced',
            ErrorCode.PetCongenitalSkillNotChange,
        )
        // pagePetGeneChange checks the DNA rarity itself. A missing or stale
        // appearance marker on an older pet must not expose a shining gene.
        ensure(old.rarity !== 6, 'Shining genes cannot be replaced', ErrorCode.PetFlashGeneNotChange)
        ensure(
            pet.ur_pos !== slot,
            'Marked shining gene replacement requires appearance reconciliation',
            ErrorCode.FunctionClosed,
        )
        if (cooldown) {
            const previous = genes[slot - 1]
            ensure(
                cooldownFruitItem(tables, pet, previous.gene_id) ||
                    petGeneProjection(tables, previous.gene_id, previous.gene_lv).mode === 'numeric',
                'Cannot replace an unrelated live passive with a cooldown fruit',
                ErrorCode.FunctionClosed,
            )
        }
        pos = slot
    }
    ensure(
        genes.filter((g) => g.gene_id === fruit.dnaParam).length < same,
        'Same gene count has reached its limit',
        ErrorCode.PetFeedItemParamIDError,
    )
    if (dna.nestCoopTag === 1)
        ensure(
            genes.filter((g) => g.pos !== pos && tables.find('pet_dna', g.gene_id)?.nestCoopTag === 1).length < limit,
            'Deviant gene count reached its limit',
            ErrorCode.PetFeedItemParamIDError,
        )
    const next = { pos, gene_id: fruit.dnaParam, gene_lv: 1 }
    if (slot) genes[slot - 1] = next
    else genes.push(next)
    const favor = String(tables.get('game').find((x) => x.title === 'FRUIT_PET_FAVORABILITY_ONCE')?.value ?? '')
        .split('|')
        .map(Number)[common.rarity]
    ensure(Number.isSafeInteger(favor) && favor >= 0, 'Fruit favor configuration unavailable', ErrorCode.GameConfig)
    return { genes, grade: petGrade(tables, { ...pet, gene_infos: genes }), favor }
}
