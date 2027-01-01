import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { grantRewards, parseRewards } from './rewards.js'
import { nextHeroAcquisitionCount, recordHeroAcquisition } from './hero-acquisition.js'
import { firstSoulessenceAcquisition } from './soulessence-acquisition.js'
import { readBag } from './dirty-rows.js'

// Gacha.proto: GachaSurprise.SurpriseType.SURPRISE_TYPE_UNSPECIFIED.
const SURPRISE_TYPE_UNSPECIFIED = 0

export function gachaPresentationResult(result) {
    ensure(
        result && typeof result === 'object' && !Array.isArray(result),
        'Invalid saved gacha result',
        ErrorCode.GameConfig,
    )
    const surprise = result.gacha_surprise
    // CBT3 dereferences this optional object in CheckUpgradeSurprise. Supply
    // the defined normal state; do not manufacture a rarity upgrade animation.
    // Old paid receipts also omitted it, so normalize their wire copy only.
    if (surprise === undefined) return { ...result, gacha_surprise: { surprise_type: SURPRISE_TYPE_UNSPECIFIED } }
    ensure(
        surprise &&
            typeof surprise === 'object' &&
            !Array.isArray(surprise) &&
            [0, 1, 2].includes(surprise.surprise_type),
        'Invalid saved gacha surprise state',
        ErrorCode.GameConfig,
    )
    return result
}

export const gachaWireItem = ({ itemtype, itemid, itemnum }) => ({
    item_type: itemtype,
    item_id: itemid,
    item_num: itemnum,
})
function duplicateItem(tables, config, count, choice, hero, extra) {
    const rows = String(config.gradeUpItem || '')
        .split('|')
        .filter(Boolean)
        .map((token) => {
            const [itemid, itemnum, ...rest] = token.split('#').map(Number)
            ensure(
                !rest.length && [itemid, itemnum].every((n) => Number.isSafeInteger(n) && n > 0),
                'Invalid duplicate hero grade item',
                ErrorCode.GameConfig,
            )
            return { itemtype: 3, itemid, itemnum }
        })
    ensure(
        rows.length && tables.find('common_item', rows[0].itemid),
        'Duplicate hero item unavailable',
        ErrorCode.GameConfig,
    )
    ensure(
        rows.every((row) => row.itemid === rows[0].itemid && row.itemnum === rows[0].itemnum),
        'Nonuniform duplicate hero conversion is not implemented',
        ErrorCode.FunctionClosed,
    )
    // Standalone hero gifts explicitly keep the grade item even at cap.
    if (!choice) return extra && count > rows.length + 1 ? undefined : rows[0]
    // PageGachaChoose counts grade steps the player can already afford.
    // Reserve one more step per duplicate, without spending held materials.
    let remaining = choice.remaining.get(config.id)
    if (remaining === undefined) {
        const grade = hero.hero_grade ?? 0
        ensure(
            rows.length === choice.maximum && Number.isInteger(grade) && grade >= 0 && grade <= choice.maximum,
            'Invalid self-choice grade progression',
            ErrorCode.GameConfig,
        )
        const stock = choice.stock.get(rows[0].itemid) ?? 0
        remaining = Math.max(0, choice.maximum - grade - Math.floor(stock / rows[0].itemnum))
    }
    choice.remaining.set(config.id, Math.max(0, remaining - 1))
    if (remaining > 0) return rows[0]
    const overflow = extraRewards(tables, 1, config.rarity, choice.maximum + 2)
    ensure(overflow.length === 1, 'Invalid self-choice overflow conversion', ErrorCode.GameConfig)
    return overflow[0]
}

export function selfChoiceProgress(tables, state, now) {
    const maximum = Number(tables.get('game').find((r) => r.title === 'HERO_MAX_GRADE')?.value)
    ensure(Number.isSafeInteger(maximum) && maximum > 0, 'Invalid self-choice grade limit', ErrorCode.GameConfig)
    const stock = new Map()
    for (const item of readBag(state.player).items) {
        if (item.deadtime && item.deadtime <= now) continue
        stock.set(item.itemid, (stock.get(item.itemid) ?? 0) + item.itemnum)
    }
    return { maximum, stock, remaining: new Map() }
}
function extraRewards(tables, type, rarity, count) {
    const rows = tables.get('gacha_add_reward')
    ensure(
        rows.every((row) =>
            [row.type, row.rarity, row.minCount, row.maxCount].every((n) => Number.isInteger(n) && n >= 0),
        ),
        'Malformed gacha extra reward bands',
        ErrorCode.GameConfig,
    )
    const matching = rows.filter(
        (row) =>
            row.type === type &&
            row.rarity === rarity &&
            (!row.minCount || count >= row.minCount) &&
            (!row.maxCount || count <= row.maxCount),
    )
    ensure(matching.length === 1, 'Gacha extra reward band unavailable or ambiguous', ErrorCode.GameConfig)
    return parseRewards(matching[0].reward)
}
export function grantGachaAcquisition(tables, state, item, { choice, extra = !choice } = {}) {
    ensure(
        [1, 9].includes(item.itemtype) && item.itemnum === 1,
        'Invalid gacha acquisition category',
        ErrorCode.GameConfig,
    )
    const config = tables.find(item.itemtype === 1 ? 'hero' : 'soulessence', item.itemid)
    ensure(
        config && Number.isInteger(config.rarity) && config.rarity > 0,
        'Gacha acquisition configuration unavailable',
        ErrorCode.GameConfig,
    )
    let transform,
        firstGet,
        count = 0,
        newHero = false,
        delivered = []
    if (item.itemtype === 1) {
        const hero = state.player.heros_info.heros.find((hero) => hero.conf_id === item.itemid && !hero.trail)
        const owned = !!hero
        count = nextHeroAcquisitionCount(state, item.itemid, owned)
        if (owned) {
            transform = duplicateItem(tables, config, count, choice, hero, extra)
            if (transform) delivered.push(...grantRewards(tables, state, [transform]))
            recordHeroAcquisition(state, item.itemid, true)
        } else {
            // 9704 returns CommonItem cards directly, without 9701's main_item.
            delivered.push(...grantRewards(tables, state, [choice ? { ...item, first_get: true } : item]))
            newHero = true
        }
        ensure(
            state.heroAcquisitionCounts[item.itemid] === count,
            'Hero acquisition counter mismatch',
            ErrorCode.GameConfig,
        )
        firstGet = newHero
    } else {
        firstGet = firstSoulessenceAcquisition(state, item.itemid)
        // Table rarity 2 is blue (three stars). Only the main draw gets this lock policy.
        delivered.push(...grantRewards(tables, state, [item], 0, { soulessenceLock: config.rarity !== 2 }))
    }
    const additions = extra ? extraRewards(tables, item.itemtype === 1 ? 1 : 2, config.rarity, count) : []
    delivered.push(...grantRewards(tables, state, additions))
    return {
        result: gachaPresentationResult({
            main_item: { ...gachaWireItem(item), ...(firstGet === undefined ? {} : { first_get: firstGet }) },
            extra_item: additions.map(gachaWireItem),
            ...(transform ? { transform_item: gachaWireItem(transform) } : {}),
        }),
        delivered,
        newHero,
        rarity: config.rarity,
        count,
    }
}
