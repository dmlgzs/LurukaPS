import { ornamentLevelReturn, ornamentMaterial, selectedOrnaments, wornOrnamentGuids } from './ornament-materials.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards } from './rewards.js'

export function ornamentSmeltPlan(tables, state, guids) {
    // ModuleItemDecompose.AddSelectedItemByGuid (06014922), current client.
    ensure(Array.isArray(guids) && guids.length > 0 && guids.length <= 500, 'Invalid ornament smelt selection')
    const selected = new Set(guids)
    ensure(selected.size === guids.length, 'Invalid or duplicate ornament smelt selection')
    const owned = selectedOrnaments(state, selected),
        worn = wornOrnamentGuids(state),
        rewards = new Map()
    const add = (reward, times = 1) => {
        const key = reward.itemtype + ':' + reward.itemid,
            previous = rewards.get(key)
        const total = (previous?.itemnum ?? 0) + reward.itemnum * times
        ensure(
            Number.isSafeInteger(total) && total > 0 && total <= 0xffffffff,
            'Ornament smelt reward overflow',
            ErrorCode.GameConfig,
        )
        rewards.set(key, { ...reward, itemnum: total })
    }
    for (const guid of guids) {
        ensure(Number.isSafeInteger(guid) && guid > 0 && guid <= 0xffffffff, 'Invalid ornament identity')
        const item = ornamentMaterial(owned, worn, guid)
        const config = tables.find('accessory', item.id)
        ensure(config, 'Ornament configuration unavailable', ErrorCode.OrnamentConfFail)
        const grade = item.grade === undefined ? 0 : item.grade
        ensure(Number.isSafeInteger(grade) && grade >= 0, 'Invalid saved ornament star', ErrorCode.GameConfig)
        const upgrades = tables.get('accessory_upgrade').filter((row) => row.rarity === config.rarity)
        ensure(
            upgrades.length && upgrades.every((row) => Number.isSafeInteger(row.grade) && row.grade > 0),
            'Ornament star configuration unavailable',
            ErrorCode.OrnamentConfFail,
        )
        ensure(
            grade <= Math.max(...upgrades.map((row) => row.grade)),
            'Saved ornament star exceeds configuration',
            ErrorCode.GameConfig,
        )
        let copies = 1
        for (let star = 1; star <= grade; star++) {
            const rows = upgrades.filter((row) => row.grade === star)
            ensure(
                rows.length === 1 && Number.isSafeInteger(rows[0].count) && rows[0].count > 0,
                'Ornament star material count unavailable',
                ErrorCode.OrnamentConfFail,
            )
            copies += rows[0].count
            ensure(
                Number.isSafeInteger(copies) && copies <= 0xffffffff,
                'Ornament smelt copy count overflow',
                ErrorCode.GameConfig,
            )
        }
        for (const reward of ornamentLevelReturn(tables, item, ErrorCode.OrnamentConfFail)) add(reward)
        // BuildRewardEntries (0601492f) uses template rarity to resolve star
        // counts. Instance quality is unrelated; strengthened returns are once.
        const text = config.smeltReturn
        ensure(typeof text === 'string', 'Invalid ornament base return', ErrorCode.GameConfig)
        const base = parseRewards(text)
        for (const reward of base) add(reward, copies)
    }
    return { selected, rewards: [...rewards.values()] }
}
