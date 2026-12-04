import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

export function elementalWorldDropSource(catalog, spawner) {
    if (spawner.objectType !== 12 || !spawner.resourceId) return null
    const item = catalog.find('world_item', spawner.resourceId),
        overwrite = item?.overwriteId && catalog.find('world_breakable_overwrite', item.overwriteId)
    if (!overwrite?.elementReward) return null
    const template = catalog.find('world_breakable_template', item.templateId)
    ensure(template, 'Elemental collection template is unavailable', ErrorCode.GameConfig)
    ensure(
        overwrite.breakableType === 1 && overwrite.allStep === 1,
        'Elemental collection reward model is not implemented',
        ErrorCode.FunctionClosed,
    )
    const choices = new Map()
    for (const part of String(overwrite.elementReward).split('|')) {
        const values = part.split('#').map(Number),
            [type, drop] = values
        ensure(
            values.length === 2 && [1, 2].includes(type) && positive(drop) && !choices.has(type),
            'Elemental collection drop mapping is malformed',
            ErrorCode.GameConfig,
        )
        ensure(
            catalog.get('drop').some((r) => r.dropId === drop),
            'Elemental collection drop definition is unavailable',
            ErrorCode.GameConfig,
        )
        choices.set(type, drop)
    }
    ensure(choices.size === 2, 'Elemental collection outcomes are incomplete', ErrorCode.GameConfig)
    return { resourceId: item.id, overwriteId: overwrite.id, choices }
}

export function elementalWorldDrop(source, input) {
    // Current CheckElementType computes1 for advantage and2 for disadvantage;
    // OnRewardResult forwards it as drop_type. element_id is a damage effect
    // config ID, not that elemental category. Do not equate these two fields.
    const type = input.drop_type ?? 0
    ensure(source.choices.has(type), 'Invalid elemental collection outcome', ErrorCode.InvalidArgument)
    return {
        dropId: source.choices.get(type),
        receipt: {
            resource_id: source.resourceId,
            overwrite_id: source.overwriteId,
            drop_type: type,
            drop_id: source.choices.get(type),
        },
    }
}
