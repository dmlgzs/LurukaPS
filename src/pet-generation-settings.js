import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const file = process.env.LURUKAPS_PET_GENERATION_FILE || fileURLToPath(new URL('../configs/pet-generation.json', import.meta.url))
const fields = ['revision', 'wild', 'hatch', 'weights', 'aptitude', 'geneCount', 'geneQuality', 'scoreRolls']
const within = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max

function check(condition, message, status = 400) {
    if (!condition) throw Object.assign(new Error(message), { status })
}

// Integer hundredths of one percent, indexed by PetSpecialType 0..5.
export function checkedGeneration(value) {
    check(value && typeof value === 'object' && Object.keys(value).every(k => fields.includes(k))
        && within(value.revision, 1, 0x7fffffff)
        && typeof value.wild === 'boolean' && typeof value.hatch === 'boolean', '奇波生成设置格式不正确')
    check(Array.isArray(value.weights) && value.weights.length === 6
        && value.weights.every(n => within(n, 0, 10000))
        && value.weights.reduce((a, b) => a + b, 0) === 10000, '六项概率之和必须为 100%')
    check(within(value.aptitude, 0, 9) && within(value.geneCount, 0, 8)
        && within(value.geneQuality, 0, 5) && within(value.scoreRolls, 1, 10), '资质、基因或评分选项超出范围')
    return Object.freeze({ ...value, weights: Object.freeze([...value.weights]) })
}

export function generationStore(path) {
    let current = checkedGeneration(JSON.parse(readFileSync(path, 'utf8')))
    return {
        get: () => current,
        save(value) {
            const input = checkedGeneration(value)
            check(input.revision === current.revision, '配置已在其他页面更新，请重新载入后修改', 409)
            const next = checkedGeneration({ ...input, revision: input.revision + 1 })
            const tmp = path + '.' + randomUUID() + '.tmp'
            try {
                writeFileSync(tmp, JSON.stringify(next, null, 4) + '\n', { flag: 'wx', flush: true })
                renameSync(tmp, path)
            } finally {
                rmSync(tmp, { force: true })
            }
            current = next
            return current
        },
    }
}
export const petGeneration = generationStore(file)
