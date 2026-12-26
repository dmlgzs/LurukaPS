import { ErrorCode } from './error-codes.js'
import { randomInt } from 'node:crypto'
import { ensure } from './handlers/common.js'
import policy from '../configs/forge-quality-policy.json' with { type: 'json' }

function qualityEntries(text) {
    const entries = String(text || '')
        .split('|')
        .filter(Boolean)
        .map((token) => {
            const [id, weight, ...extra] = token.split('#').map(Number)
            ensure(
                !extra.length && Number.isInteger(id) && id > 0 && Number.isInteger(weight) && weight > 0,
                'Invalid custom ornament quality',
                ErrorCode.GameConfig,
            )
            return { id, weight }
        })
    const total = entries.reduce((sum, entry) => sum + entry.weight, 0)
    ensure(total > 0 && Number.isSafeInteger(total), 'Missing custom ornament quality', ErrorCode.GameConfig)
    return entries
}
function quality(entries, rng) {
    let draw = rng(entries.reduce((sum, entry) => sum + entry.weight, 0))
    for (const entry of entries) {
        draw -= entry.weight
        if (draw < 0) return entry.id
    }
    throw Error('Invalid custom ornament quality draw')
}

export function customOrnamentConfiguration(tables, id) {
    const custom = tables.find('accessory_customed', id),
        accessory = tables.find('accessory', custom?.accessoryId)
    ensure(custom && accessory, 'Unknown custom ornament', ErrorCode.OrnamentConfFail)
    return { custom, accessory, qualities: qualityEntries(custom.quality) }
}

// 36013498 HomeStoreModule_ProductAccessory.BuildQualityProbabilityRow.
// The fifth adjustment reduces the first weight even for four-tier gear.
export function forgeQualityWeights(tables, id, score) {
    const { accessory, qualities } = customOrnamentConfiguration(tables, id)
    if (score === 0) return qualities
    const count = accessory.rarity === 4 ? 5 : [2, 3].includes(accessory.rarity) ? 4 : 0
    ensure(count, 'Unsupported forge rarity group', ErrorCode.FunctionClosed)
    const row = tables.find('accessory_pet_product', score)
    ensure(
        Number.isSafeInteger(score) && score > 0 && row?.id === score,
        'Forge labor score unavailable',
        ErrorCode.HomeNoProductConf,
    )
    const delta = [row.adjust1, row.adjust2, row.adjust3, row.adjust4, row.adjust5]
    const base = qualities.sort((a, b) => a.id - b.id)
    ensure(
        base.length === count &&
            base.every((entry, i) => entry.id === i + 1) &&
            delta.every((value) => Number.isInteger(value) && value >= -2147483648 && value <= 2147483647),
        'Malformed forge quality weights',
        ErrorCode.GameConfig,
    )
    delta[0] -= row.adjust2 + row.adjust3 + row.adjust4 + row.adjust5
    return base.map(({ id, weight }, i) => ({ id, weight: Math.max(1, weight + delta[i]) }))
}

export function rollForgeQuality(tables, id, score, rng = randomInt) {
    ensure(policy.rollAt === 'queue-entry', 'Invalid forge quality timing', ErrorCode.GameConfig)
    const entries = forgeQualityWeights(tables, id, score)
    return { customId: id, laborScore: score, quality: quality(entries, rng) }
}

export function createCustomOrnaments(tables, state, id, count, rng = randomInt, forgeQuality) {
    const { custom, accessory, qualities } = customOrnamentConfiguration(tables, id)
    if (forgeQuality !== undefined)
        ensure(
            count === 1 &&
                forgeQuality?.customId === id &&
                qualities.some((entry) => entry.id === forgeQuality.quality),
            'Saved forge quality does not match this output',
            ErrorCode.GameConfig,
        )
    state.ornaments ??= []
    ensure(
        Number.isInteger(count) && count > 0 && count <= 1000 && state.ornaments.length + count <= 10000,
        'Ornament bag limit',
    )
    let next = Math.max(state.nextOrnamentGuid || 1, ...state.ornaments.map((entry) => entry.guid + 1))
    ensure(next + count - 1 <= 0xffffffff, 'Ornament identity space exhausted')
    const created = []
    for (let i = 0; i < count; i++)
        created.push({
            guid: next++,
            id: accessory.id,
            lv: 0,
            infos: [],
            wear_hero: '0',
            lock: false,
            group: 0,
            score: custom.score || 0,
            affixes: [],
            ele_group: 0,
            grade: custom.grade || 0,
            quality: forgeQuality?.quality ?? quality(qualities, rng),
        })
    state.ornaments.push(...created)
    state.nextOrnamentGuid = next
    state.ornamentRevision = (state.ornamentRevision || 0) + 1
    return created
}
