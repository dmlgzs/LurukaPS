import { randomInt } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { applyHatchEffects } from './hatch-effects.js'

// Current ProtoEnum.PetSpecialType; the three flags are not freely combinable.
const types = [
    { id: 0, name: '普通' },
    { id: 1, name: '异色', variant: true },
    { id: 2, name: '闪光', flash: true },
    { id: 3, name: '闪光异色', flash: true, variant: true },
    { id: 4, name: '星彩', star: true },
    { id: 5, name: '闪光星彩', flash: true, star: true },
]

export function parseGMPetSpecial(value) {
    const type = types.find((row) => String(row.id) === value || row.name === value)
    ensure(type, '奇波特殊类型应为0普通、1异色、2闪光、3闪光异色、4星彩或5闪光星彩', ErrorCode.InvalidArgument)
    return type
}

export function applyGMPetAppearance(tables, pet, type, rng = randomInt) {
    const config = tables.find('pet', pet.config_id)
    ensure(config, '奇波配置不存在', ErrorCode.PetConfNotExist)
    if (type.star) ensure(config.petColorParam, '该奇波没有可用星彩配色', ErrorCode.FunctionClosed)
    // Use the same validated model/palette pools as hatching, without an egg
    // probability draw or a fallback to an ordinary pet after an explicit request.
    applyHatchEffects(tables, pet, { flash: !!type.flash, variant: !!type.variant, star: !!type.star }, rng)
}

export function gmPetAppearanceOptions(tables, id) {
    ensure(tables.find('pet', id), '奇波配置不存在', ErrorCode.PetConfNotExist)
    return types.map((type) => {
        try {
            applyGMPetAppearance(tables, { config_id: id }, type, () => 0)
            return { id: type.id, name: type.name, enabled: true }
        } catch (error) {
            if (![ErrorCode.FunctionClosed, ErrorCode.GameConfig].includes(error.code)) throw error
            return {
                id: type.id,
                name: type.name,
                enabled: false,
                reason:
                    error.code === ErrorCode.FunctionClosed
                        ? type.star
                            ? '无星彩配色'
                            : '无异色模型'
                        : '配置缺失或损坏',
                gameErrorCode: error.code,
            }
        }
    })
}
