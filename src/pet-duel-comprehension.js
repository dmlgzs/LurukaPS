import { sharedRow } from './shared-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const catalogs = new WeakMap()
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    const attrs = new Set(tables.get('pet_learningenum').map((r) => r.attributeEnum)),
        rows = new Map()
    for (const row of tables.get('pet_talent_upgrade')) {
        const key = row.attrId + ':' + row.level
        ensure(!rows.has(key), 'Duplicate duel aptitude curve', ErrorCode.GameConfig)
        rows.set(key, row)
    }
    const result = { attrs, rows }
    catalogs.set(tables, result)
    return result
}

// PetBaseAttrProvider uses kibo_comprehension in the arena. Both fields share
// the current tier, but each reads its own pet_talent_upgrade interval.
// Project instead of persisting a second copy that training could leave stale.
export function petDuelComprehension(tables, pet) {
    const model = catalog(tables),
        source = pet.comprehension
    ensure(
        Array.isArray(source) && source.length === model.attrs.size,
        'Pet duel aptitudes are incomplete',
        ErrorCode.PetComprehensionNotExist,
    )
    const seen = new Set(),
        saved = new Map(
            (Array.isArray(pet.kibo_comprehension) ? pet.kibo_comprehension : [])
                .filter((r) => r && typeof r === 'object')
                .map((r) => [r.attr_id, r]),
        )
    return source.map((row) => {
        ensure(
            row &&
                model.attrs.has(row.attr_id) &&
                !seen.has(row.attr_id) &&
                Number.isInteger(row.level) &&
                row.level > 0,
            'Malformed pet duel aptitude tier',
            ErrorCode.GameConfig,
        )
        seen.add(row.attr_id)
        const config = model.rows.get(row.attr_id + ':' + row.level),
            before = saved.get(row.attr_id)
        ensure(
            config &&
                Number.isSafeInteger(config.kiboDuelInterA) &&
                config.kiboDuelInterA >= 0 &&
                Number.isSafeInteger(config.kiboDuelInterB) &&
                config.kiboDuelInterB >= config.kiboDuelInterA,
            'Pet duel aptitude curve is unavailable',
            ErrorCode.GameConfig,
        )
        const retained =
            before?.level === row.level &&
            Number.isSafeInteger(before.value) &&
            before.value >= config.kiboDuelInterA &&
            before.value <= config.kiboDuelInterB
        ensure(
            retained || config.kiboDuelInterA === config.kiboDuelInterB,
            'Pet duel aptitude interval needs an issued value',
            ErrorCode.FunctionClosed,
        )
        return { ...row, value: retained ? before.value : config.kiboDuelInterA }
    })
}

export function petDuelComprehensionPresentation(tables, payload, protocol) {
    const bag = payload?.pet_infos
    if (!bag?.pets) return payload
    return {
        ...payload,
        pet_infos: {
            ...bag,
            // Earlier steps replaced the row of any pet they present differently.
            pets: bag.pets.map((pet) => {
                const present = () =>
                    Array.isArray(pet.comprehension)
                        ? { ...pet, kibo_comprehension: petDuelComprehension(tables, pet) }
                        : pet
                return sharedRow(protocol, 'CSProtoPetInfoSync', pet, tables, present) ?? present()
            }),
        },
    }
}
