import { parseRewards, grantRewards } from './rewards.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { levelDropCapacity } from './element-storage.js'

const upperBounds = new WeakMap(),
    uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

// User-approved LOCAL inference: the client demonstrably uses these upper bounds
// for visual splitting; its backend levelStepDrop selector is not recovered.
// The approved runtime does not claim this is the official backend selector.
export function grantRebornDoorLevelRewards(c, pack, level, catalogue) {
    if (!pack.levelStepDrop) return undefined
    if (!upperBounds.has(c.tables)) {
        const row = c.tables.get('game').find((item) => item.title === 'ENEMY_LEVEL_STEP'),
            values = String(row?.value ?? '')
                .split('|')
                .map(Number)
        ensure(
            row?.type === 'list<int>' &&
                values.length > 0 &&
                values.every((value, i) => uint(value) && value > (values[i - 1] ?? 0)),
            'Malformed enemy level upper bounds',
            ErrorCode.GameConfig,
        )
        upperBounds.set(c.tables, values)
    }
    const bounds = upperBounds.get(c.tables),
        tokens = String(pack.levelStepDrop).split('|'),
        index = bounds.findIndex((bound) => level <= bound)
    ensure(
        uint(level) && level > 0 && index >= 0 && tokens.length === bounds.length,
        'Enemy level rewards do not match current bands',
        ErrorCode.GameConfig,
    )
    const recipe = parseRewards(tokens[index])
    ensure(
        recipe.length === 1 && recipe[0].itemtype === 27 && recipe[0].itemnum <= 512,
        'Enemy level reward model is not implemented',
        ErrorCode.FunctionClosed,
    )
    const requested = new Map(),
        budget = { count: 0 }
    for (let count = 0; count < recipe[0].itemnum; count++) {
        for (const item of catalogue.drops(recipe[0].itemid, c.randomInt, budget)) {
            ensure(item.itemtype === 10, 'Enemy level reward asset model is not implemented', ErrorCode.FunctionClosed)
            const total = (requested.get(item.itemid)?.itemnum ?? 0) + item.itemnum
            ensure(uint(total) && total > 0, 'Enemy level reward quantity overflow', ErrorCode.GameConfig)
            requested.set(item.itemid, { itemtype: 10, itemid: item.itemid, itemnum: total })
        }
    }
    const rewards = []
    for (const item of requested.values()) {
        const currency = c.tables.find('currency', item.itemid)
        ensure(
            currency &&
                typeof currency.dropPrefab === 'string' &&
                currency.dropPrefab.length > 0 &&
                uint(currency.holdLimit) &&
                currency.holdLimit > 0,
            'Enemy level currency delivery model is unavailable',
            ErrorCode.FunctionClosed,
        )
        const attrs = c.state.player.attr_infos.attrs.filter((attr) => attr.attr_id === item.itemid)
        ensure(
            attrs.length <= 1 && /^(0|[1-9]\d*)$/.test(String(attrs[0]?.attr_val ?? '0')),
            'Malformed enemy level currency balance',
            ErrorCode.GameConfig,
        )
        const held = BigInt(attrs[0]?.attr_val ?? '0'),
            available = levelDropCapacity(c.tables, currency, attrs[0]) - held,
            amount = available <= 0n ? 0 : Number(available < BigInt(item.itemnum) ? available : BigInt(item.itemnum))
        // LOCAL cap timing: accept the real kill, credit only available space,
        // preserve an old over-cap balance and never fabricate a later claim.
        if (amount) rewards.push({ ...item, itemnum: amount })
    }
    return {
        level,
        index,
        upperBound: bounds[index],
        token: tokens[index],
        requested: [...requested.values()],
        granted: grantRewards(c.tables, c.state, rewards),
    }
}
