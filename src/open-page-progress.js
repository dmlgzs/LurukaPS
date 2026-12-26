import { ErrorCode } from './error-codes.js'
import { ensure, GameError } from './handlers/common.js'
import { wornSoulHeroes } from './journey-soul-wear.js'
import { requestStateWrite } from './request-writes.js'
import policy from '../configs/guide-condition-policy.json' with { type: 'json' }

const OPEN_PAGE = 12217
const HOME_BUFF = 15095
const soul = policy.soulUse

function usesSoulCondition(tables) {
    return tables.find('common_condition', soul.conditionId)?.name === 'PlayerUsedSoulEssence'
}

export function recordSoulWear(c, heroId) {
    if (c.state.guideSoulUsed || !soul.onPermanentWear || !usesSoulCondition(c.tables)) return
    if (!wornSoulHeroes(c.tables, c.state).has(String(heroId))) return
    c.state.guideSoulUsed = true
    requestStateWrite(c.state, 'guideSoulUsed')
    c.pushBefore('SCProtoConditionRecord', { u32s: [soul.conditionId] })
}

function page(tables, id) {
    const row = tables.find('common_condition_openpage', id)
    return row?.id === id && row.prefeb ? row : null
}

function homeBuffPage(tables, row) {
    return (
        row.condition === HOME_BUFF + '#1' &&
        tables.find('common_condition', HOME_BUFF)?.name === 'PlayerOpenedHomeBuffUI'
    )
}

// 9907 replaces the client's entire page map. 9909 adds to a separate
// condition set. Do not restore pages from unlocked systems or guide steps.
export function openPageSnapshot(tables, state) {
    const ids = new Set()
    const conditions = []
    if (usesSoulCondition(tables)) {
        // LOCAL. Upgrade an existing save only once. Never infer a previous
        // equip from an inventory item, a trial or a journey completion.
        if (state.guideSoulUsed === undefined) {
            try {
                state.guideSoulUsed = soul.initializeFromCurrentBinding && wornSoulHeroes(tables, state).size > 0
            } catch (error) {
                if (!(error instanceof GameError)) throw error
                console.warn('[guide] Cannot verify initial soul binding', error.message)
            }
        }
        if (state.guideSoulUsed === true) conditions.push(soul.conditionId)
    }
    let home = false
    for (const id of state.openPages ?? []) {
        const row = page(tables, id)
        if (!row) continue
        ids.add(id)
        if (homeBuffPage(tables, row)) home = true
    }
    if (home) conditions.push(HOME_BUFF)
    return { pages: [...ids], conditions }
}

export function recordOpenPage(c, request) {
    if (request.key !== OPEN_PAGE) return false
    const args = request.args
    ensure(
        args?.length === 2 && Number.isInteger(args[0]) && args[0] > 0 && args[1] === 1,
        'Invalid open page event',
        ErrorCode.InvalidArgument,
    )
    const row = page(c.tables, args[0])
    ensure(row, 'Unknown open page', ErrorCode.InvalidArgument)
    ensure(
        c.tables.find('common_condition', OPEN_PAGE)?.name === 'OpenPage',
        'Invalid page condition mapping',
        ErrorCode.GameConfig,
    )
    const known = c.state.openPages ?? []
    if (known.includes(row.id)) return true
    // 0602cc7c still sends 9904 when the authored page condition is false.
    // It is not an admission check. Both home science pages share one flag.
    const first =
        homeBuffPage(c.tables, row) &&
        !known.some((id) => {
            const other = page(c.tables, id)
            return other && homeBuffPage(c.tables, other)
        })
    c.state.openPages = [...known, row.id]
    c.pushBefore('CSProtoOpenPageResult', { u32: row.id })
    if (first) c.pushBefore('SCProtoConditionRecord', { u32s: [HOME_BUFF] })
    return true
}
