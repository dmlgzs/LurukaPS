import { handbookObtainCount } from './pet-handbook-obtains.js'
import { readDraftField } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const models = new WeakMap(),
    positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
function model(tables) {
    if (!models.has(tables)) {
        const ids = new Set()
        for (const row of tables.get('pet')) {
            if (row.iconographyshow !== 1 || !row.iconographyTaskId) continue
            ensure(positive(row.id) && !ids.has(row.id), 'Invalid handbook species definition', ErrorCode.GameConfig)
            ids.add(row.id)
        }
        models.set(tables, ids)
    }
    return models.get(tables)
}

export function handbookCountRule(tables, tokens) {
    return (
        tokens.length === 2 &&
        tokens[0] === 33001 &&
        positive(tokens[1]) &&
        tables.find('common_condition', 33001)?.name === 'PetHandBookCnt' &&
        model(tables).size > 0
    )
}

export function handbookCountValue(tables, state, _tokens, facts = new Map()) {
    const key = 'finish-pet-handbook-obtained-species'
    if (facts.has(key)) return facts.get(key)
    const handbook = readDraftField(state, 'petHandbook') ?? {},
        current = model(tables)
    ensure(
        handbook && typeof handbook === 'object' && !Array.isArray(handbook),
        'Invalid handbook species source',
        ErrorCode.GameConfig,
    )
    let count = 0
    for (const [id, row] of Object.entries(handbook)) {
        const pet = Number(id)
        // Preserve retired/hidden entries without treating them as current
        // visible book slots. A legacy roster alone is not acquisition proof.
        if (!current.has(pet)) continue
        ensure(
            String(pet) === id && row && typeof row === 'object' && !Array.isArray(row) && row.pet_id === pet,
            'Invalid handbook species record',
            ErrorCode.GameConfig,
        )
        if (handbookObtainCount(row) > 0) count++
    }
    facts.set(key, count)
    return count
}
