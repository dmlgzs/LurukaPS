import { soulMaterials } from './soul-materials.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards } from './rewards.js'

export function soulDecomposePlan(tables, state, guids) {
    const limit = Number(
        tables.get('game').find((row) => row.title === 'SOULESSENCE_DECOMPOSE_SELECT_COUNT_LIMIT')?.value,
    )
    ensure(
        Number.isSafeInteger(limit) && limit > 0,
        'Soul decompose limit configuration unavailable',
        ErrorCode.GameConfig,
    )
    ensure(Array.isArray(guids) && guids.length > 0 && guids.length <= limit, 'Invalid soul decompose selection')
    const selected = new Set(guids)
    ensure(selected.size === guids.length, 'Duplicate soul decompose selection')
    const materials = soulMaterials(state, guids)
    const counts = new Map(),
        rewards = new Map()
    for (const guid of guids) {
        const item = materials.items.get(guid)
        ensure(item, 'Soul essence is not owned', ErrorCode.SoulEssenceNotExist)
        const config = tables.find('soulessence', item.id)
        ensure(config, 'Soul essence configuration unavailable', ErrorCode.SoulEssenceConfNotExist)
        ensure(
            Number.isInteger(config.rarity) &&
                config.rarity > 0 &&
                Number.isInteger(item.lv) &&
                item.lv >= 1 &&
                Number.isInteger(item.advance) &&
                item.advance >= 1,
            'Invalid soul decomposition item state',
            ErrorCode.GameConfig,
        )
        ensure(!item.lock, 'Soul essence is locked', ErrorCode.LockSoulEssence)
        ensure(!materials.worn(item), 'Soul essence is equipped', ErrorCode.SoulEssenceOnWear)
        // Current PageSoulEssenceDecompose._InitSoulEssenceData explicitly
        // excludes strengthened/refined and rarity-4 items from this operation.
        ensure(
            !item.zombie && item.lv === 1 && item.advance === 1 && config.rarity !== 4,
            'Soul essence is not eligible for decomposition',
        )
        counts.set(config.decomposed, (counts.get(config.decomposed) ?? 0) + 1)
    }
    // The same refund can occur hundreds of times in a single selection.
    // Validate ownership and locks per GUID, but parse each reward list once.
    for (const [text, count] of counts) {
        // Current decompose UI admits an otherwise eligible item even when its
        // configured preview is empty. Confirmation still submits its GUID;
        // that explicit empty string means no refund, not a missing column.
        ensure(typeof text === 'string', 'Soul decomposition reward configuration unavailable', ErrorCode.GameConfig)
        const configured = parseRewards(text)
        ensure(
            configured.length > 0 || text === '',
            'Soul decomposition reward configuration is malformed',
            ErrorCode.GameConfig,
        )
        for (const reward of configured) {
            const key = reward.itemtype + ':' + reward.itemid
            const previous = rewards.get(key),
                total = (previous?.itemnum ?? 0) + reward.itemnum * count
            ensure(
                Number.isSafeInteger(total) && total <= 0xffffffff,
                'Soul decomposition reward overflow',
                ErrorCode.GameConfig,
            )
            rewards.set(key, { ...reward, itemnum: total })
        }
    }
    // Preview adds the table list once per instance; no grade/level multiplier
    // or returned strengthening XP is part of that current client calculation.
    return { selected, rewards: [...rewards.values()] }
}
