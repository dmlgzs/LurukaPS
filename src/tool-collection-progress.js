import { markAchievementSource, readDraftBranch, readDraftField } from './dirty-rows.js'
import policy from '../configs/tool-collection-progress-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const maximum = (1n << 64n) - 1n
const decimal = (v) => typeof v === 'string' && /^(0|[1-9]\d{0,19})$/.test(v) && BigInt(v) <= maximum
ensure(
    policy.version === 1 &&
        policy.condition === 12047 &&
        policy.predicateName === 'CollectNum' &&
        policy.source === 'accepted-tool-resource-material-units' &&
        policy.classification === 'collection-tool-type-action' &&
        policy.systemId === 1506 &&
        policy.rarityBuffId === 5027 &&
        policy.legacyBackfill === false,
    'Tool collection progress policy is unavailable',
    ErrorCode.GameConfig,
)
const warnings = new Set(),
    models = new WeakMap()
function warn(reason) {
    if (warnings.has(reason)) return
    warnings.add(reason)
    if (warnings.size > 128) warnings.delete(warnings.values().next().value)
    try {
        console.warn('[tool-collection-progress]', JSON.stringify({ reason, action: 'preserve-reward-skip-statistic' }))
    } catch {
        /* An optional statistic must not block resource awards. */
    }
}
// Cache only static choices. Learning or resetting technology must affect
// the next interaction, including another character on the same server.
function model(tables) {
    const cached = models.get(tables)
    if (cached) return cached
    const tools = tables
        .get('collection_tool')
        .filter((r) => positive(r.id) && positive(r.rarity))
        .sort((a, b) => b.rarity - a.rarity || b.id - a.id)
    const types = new Map()
    for (const row of tables.get('collection_tool_type')) {
        const group = String(row.typegroup ?? '')
            .split('|')
            .map(Number)
        types.set(row.type, {
            action: row.action,
            tools: group.every(positive) ? tools.filter((tool) => group.includes(tool.type)) : [],
        })
    }
    const technology = [],
        seen = new Set()
    for (const row of tables.get('home_technology')) {
        const key = row.type + ':' + row.level
        if (seen.has(key)) continue
        seen.add(key)
        const ids = String(row.buffId ?? '')
            .split('|')
            .map(Number)
        if (!ids.includes(policy.rarityBuffId)) continue
        const groups = String(row.buffParams ?? '').split('|')
        for (const [i, id] of ids.entries())
            if (id === policy.rarityBuffId)
                technology.push({ type: row.type, level: row.level, bonus: Number(groups[i]?.split('#')[0]) })
    }
    const data = { types, technology }
    models.set(tables, data)
    return data
}
function rarity(state, data) {
    const locks = state.player?.basic_info?.lock_system
    if (!Array.isArray(locks) || locks.includes(policy.systemId)) return 0
    const levels = readDraftField(readDraftBranch(state, 'home'), 'technology')?.levels ?? {}
    if (!object(levels)) {
        warn('unproven-technology-state')
        return 0
    }
    let result = 1
    for (const { type, level, bonus } of data.technology) {
        if (levels[type]?.level !== level) continue
        if (!uint(bonus) || !uint(result + bonus)) {
            warn('unproven-tool-rarity-bonus')
            return 0
        }
        result += bonus
    }
    return result
}
export function toolCollectionSource(tables, state, row, spawner, input) {
    if (input.interact_type !== 1 || !positive(input.tool_type) || !positive(input.tool_cfg_id)) return null
    if (
        row.isstory ||
        row.statusReward ||
        spawner.objectType !== 12 ||
        tables.find('world_city', state.world.map_id)?.type !== 1 ||
        (input.drop_type ?? 0) !== 0
    )
        return null
    const item = tables.find('world_item', spawner.resourceId)
    if (!item) {
        warn('unproven-world-item')
        return null
    }
    // HitCollectionAction uses the overwrite when present, otherwise template.
    const breakable =
            tables.find('world_breakable_overwrite', item.overwriteId) ??
            tables.find('world_breakable_template', item.templateId),
        data = model(tables),
        type = data.types.get(input.tool_type)
    if (breakable?.toolTypeID !== input.tool_type || !type || ![1, 2].includes(type.action)) {
        warn('unproven-source-tool-type')
        return null
    }
    const max = rarity(state, data)
    if (!positive(max) || !type.tools.length) return null
    const best = type.tools.find((tool) => tool.rarity <= max)
    if (best?.id !== input.tool_cfg_id) {
        warn('unproven-best-tool-quote')
        return null
    }
    return { action: type.action }
}
// LOCAL: apply the verified tool's yield to each distinct material once.
// Keep reward rows immutable: direct drops may borrow the catalogue's ordinary reward.
export function toolCollectionYield(tables, toolId, rewards, randomInt) {
    const rate = tables.find('collection_tool', toolId)?.dropRate
    if (!rate || !policy.materialBonus.enabled) return rewards
    const scale = policy.materialBonus.scale
    ensure(uint(rate) && positive(scale), 'Invalid collection tool yield', ErrorCode.GameConfig)
    const byItem = new Map(),
        result = []
    for (const row of rewards) {
        if (row.itemtype !== 3) {
            result.push(row)
            continue
        }
        const previous = byItem.get(row.itemid)
        if (previous) previous.itemnum += row.itemnum
        else {
            const material = { ...row }
            byItem.set(row.itemid, material)
            result.push(material)
        }
    }
    for (const item of byItem.values()) {
        const scaled = item.itemnum * rate
        ensure(
            positive(item.itemnum) && Number.isSafeInteger(scaled),
            'Invalid collection tool quantity',
            ErrorCode.GameConfig,
        )
        const remainder = scaled % scale
        item.itemnum += Math.floor(scaled / scale) + (remainder && randomInt(scale) < remainder ? 1 : 0)
        ensure(positive(item.itemnum), 'Collection tool reward overflow', ErrorCode.GameConfig)
    }
    return result
}

function read(state) {
    const saved = state.toolCollectionProgress
    if (saved === undefined) return { version: 1, units: {} }
    if (
        !object(saved) ||
        saved.version !== 1 ||
        !object(saved.units) ||
        Object.entries(saved.units).some(([key, value]) => !['1', '2'].includes(key) || !decimal(value))
    ) {
        warn('unproven-saved-units')
        return null
    }
    return saved
}
export function recordToolCollection(state, source, rewards) {
    if (!source || ![1, 2].includes(source.action)) return false
    const old = read(state)
    if (!old) return false
    let amount = 0n
    for (const row of rewards) {
        if (row.itemtype !== 3) continue
        if (!positive(row.itemnum)) {
            warn('unproven-material-quantity')
            return false
        }
        amount += BigInt(row.itemnum)
    }
    if (!amount) return false
    const key = String(source.action),
        total = BigInt(old.units[key] ?? '0') + amount
    if (total > maximum) {
        warn('material-unit-overflow')
        return false
    }
    markAchievementSource(state, 'tool-collection')
    state.toolCollectionProgress = { version: 1, units: { ...old.units, [key]: String(total) } }
    return true
}
export function toolCollectionRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === policy.condition &&
        [1, 2].includes(tokens[1]) &&
        positive(tokens[2]) &&
        tables.find('common_condition', policy.condition)?.name === policy.predicateName
    )
}
export function toolCollectionValue(tables, state, tokens, facts = new Map()) {
    if (!toolCollectionRule(tables, tokens)) return null
    const key = 'tool-collection-units'
    if (!facts.has(key)) facts.set(key, read(state))
    const saved = facts.get(key)
    if (!saved) return null
    const total = BigInt(saved.units[tokens[1]] ?? '0'),
        target = BigInt(tokens[2])
    return Number(total > target ? target : total)
}
