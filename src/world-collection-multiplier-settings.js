import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const file =
    process.env.LURUKAPS_WORLD_COLLECTION_MULTIPLIER_FILE ||
    fileURLToPath(new URL('../configs/world-collection-multiplier.json', import.meta.url))
const fields = ['revision', 'enabled', 'multiplier', 'dungeonChestEnabled', 'dungeonChestMultiplier']
const dungeonChestDefaults = Object.freeze({ dungeonChestEnabled: false, dungeonChestMultiplier: 10 })
// The quantity-based reward families emitted by current dungeon chest pools:
// common items, currencies/experience, and equipment generation recipes.
const dungeonChestRewardTypes = new Set([3, 10, 33])
const within = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max

function check(condition, message, status = 400) {
    if (!condition) throw Object.assign(new Error(message), { status })
}

// multiplier is the quantity applied to itemtype 3 rewards from wild collection objects.
export function checkedWorldCollectionMultiplier(value) {
    const normalized =
        value && typeof value === 'object' && !Array.isArray(value) ? { ...dungeonChestDefaults, ...value } : value
    check(
        normalized &&
            typeof normalized === 'object' &&
            !Array.isArray(normalized) &&
            Object.keys(value).every((key) => fields.includes(key)) &&
            within(normalized.revision, 1, 0x7fffffff) &&
            typeof normalized.enabled === 'boolean' &&
            within(normalized.multiplier, 1, 20) &&
            typeof normalized.dungeonChestEnabled === 'boolean' &&
            [10, 20].includes(normalized.dungeonChestMultiplier),
        '采集与副本宝箱倍数设置格式不正确',
    )
    return Object.freeze({ ...normalized })
}

export function worldCollectionMultiplierStore(path) {
    let current = checkedWorldCollectionMultiplier(JSON.parse(readFileSync(path, 'utf8')))
    return {
        get: () => current,
        save(value) {
            const input = checkedWorldCollectionMultiplier(value)
            check(input.revision === current.revision, '配置已在其他页面更新，请重新载入后修改', 409)
            const next = checkedWorldCollectionMultiplier({ ...input, revision: input.revision + 1 })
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

export const worldCollectionMultiplier = worldCollectionMultiplierStore(file)

export function activeWorldCollectionMultiplier() {
    const current = worldCollectionMultiplier.get()
    return current.enabled ? current.multiplier : 1
}

export function activeDungeonChestRewardMultiplier() {
    const current = worldCollectionMultiplier.get()
    return current.dungeonChestEnabled ? current.dungeonChestMultiplier : 1
}

// Only the material quantity changes. Drop selection, item identity, other reward types,
// collection counters and the returned drop IDs remain untouched.
export function scaleWorldCollectionRewards(rewards, multiplier = activeWorldCollectionMultiplier()) {
    if (!Array.isArray(rewards) || multiplier === 1) return rewards
    return rewards.map((reward) => {
        if (reward?.itemtype !== 3) return reward
        const amount = reward.itemnum * multiplier
        return { ...reward, itemnum: Math.min(0xffffffff, amount) }
    })
}

// Dungeon chest drops are rolled once at their normal weights. Only granted
// quantities change; drop selection, costs, counters and unique rewards do not.
export function scaleDungeonChestRewards(rewards, multiplier = activeDungeonChestRewardMultiplier()) {
    if (!Array.isArray(rewards) || multiplier === 1) return rewards
    return rewards.map((reward) => {
        if (!dungeonChestRewardTypes.has(reward?.itemtype)) return reward
        const amount = reward.itemnum * multiplier
        return { ...reward, itemnum: Math.min(0xffffffff, amount) }
    })
}
