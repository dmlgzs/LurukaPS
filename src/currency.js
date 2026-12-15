import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
export function restoreMissingStamina(tables, state) {
    const attrs = state.player.attr_infos.attrs
    if (attrs.some((attr) => attr.attr_id === 3)) return false
    const initial = Number(tables.get('game').find((row) => row.title === 'STAMINA_ACCOUNT_INITAIL')?.value)
    ensure(Number.isSafeInteger(initial) && initial >= 0, 'Missing initial stamina configuration', ErrorCode.GameConfig)
    attrs.push({ attr_id: 3, attr_val: String(initial) })
    return true
}
// Current MyPlayerData.GetCurrencyNum06029d82 reads resource attributes.
// Keep legacy wallet fields and resource attributes in sync for old saves and UI.
export function syncCurrencyMirrors(player) {
    const attrs = readDraftField(player, 'attr_infos')?.attrs
    if (!attrs) return false
    const basic = readDraftField(player, 'basic_info')
    let changed = false
    for (const [id, key] of [
        [1, 'diamond'],
        [2, 'gold'],
    ]) {
        const value = basic[key]
        if (value === undefined) continue
        ensure(Number.isSafeInteger(value) && value >= 0, 'Invalid currency balance', ErrorCode.InvalidLogic)
        const old = attrs.find((a) => a.attr_id === id),
            text = String(value)
        if (!old) {
            player.attr_infos.attrs.push({ attr_id: id, attr_val: text })
            changed = true
        } else if (old.attr_val !== text) {
            player.attr_infos.attrs.find((a) => a.attr_id === id).attr_val = text
            changed = true
        }
    }
    return changed
}

const linkPowerSchedules = new WeakMap()
const initialLinkPowers = new WeakMap()
export function initialLinkPower(tables) {
    const rows = tables.get('game')
    if (!initialLinkPowers.has(rows)) {
        const matches = rows.filter((row) => row.title === 'CONNECT_POWER'),
            value = Number(matches[0]?.value)
        ensure(
            matches.length === 1 &&
                matches[0].type === 'int' &&
                Number.isSafeInteger(value) &&
                value >= 0 &&
                value <= 0xffffffff,
            'Invalid initial link-power configuration',
            ErrorCode.GameConfig,
        )
        initialLinkPowers.set(rows, String(value))
    }
    return initialLinkPowers.get(rows)
}
export function playerLevelLinkPower(tables, level) {
    ensure(Number.isSafeInteger(level) && level > 0, 'Invalid player level', ErrorCode.GameConfig)
    const rows = tables.get('player_level')
    let schedule = linkPowerSchedules.get(rows)
    if (!schedule) {
        schedule = new Map()
        let total = 0
        const sorted = [...rows].sort((a, b) => a.id - b.id)
        for (const [index, row] of sorted.entries()) {
            ensure(row.id === index + 1, 'Invalid player level schedule', ErrorCode.GameConfig)
            for (const token of String(row.reward ?? '')
                .split('|')
                .filter(Boolean)) {
                const [type, id, amount, ...rest] = token.split('#').map(Number)
                if (type !== 10 || id !== 22) continue
                ensure(
                    !rest.length && Number.isSafeInteger(amount) && amount > 0 && amount <= 0xffffffff,
                    'Invalid level link-power configuration',
                    ErrorCode.GameConfig,
                )
                total += amount
                ensure(Number.isSafeInteger(total), 'Level link-power overflow', ErrorCode.GameConfig)
            }
            schedule.set(row.id, String(total))
        }
        linkPowerSchedules.set(rows, schedule)
    }
    ensure(schedule.has(level), 'Player level configuration unavailable', ErrorCode.GameConfig)
    return schedule.get(level)
}

const linkPowerTechnologies = new WeakMap()
export function technologyLinkPower(tables, state) {
    const rows = tables.get('home_technology')
    let definitions = linkPowerTechnologies.get(rows)
    if (!definitions) {
        definitions = new Map()
        for (const row of rows) {
            const ids = String(row.buffId ?? '')
                .split('|')
                .map(Number)
            if (!ids.includes(5024)) continue
            const buff = tables.find('home_buff', 5024),
                params = String(row.buffParams ?? '').split('|')
            ensure(
                buff?.type === 1 &&
                    buff.algorithmType === 3 &&
                    buff.isTechnologyBuff === 1 &&
                    !row.buffCondition &&
                    params.length === ids.length,
                'Unsupported technology link-power buff',
                ErrorCode.GameConfig,
            )
            let amount = 0
            for (const [index, id] of ids.entries()) {
                if (id !== 5024) continue
                ensure(/^\d+$/.test(params[index]), 'Invalid technology link power', ErrorCode.GameConfig)
                amount += Number(params[index])
            }
            ensure(
                Number.isSafeInteger(amount) &&
                    amount >= 0 &&
                    Number.isSafeInteger(row.type) &&
                    row.type > 0 &&
                    Number.isSafeInteger(row.level) &&
                    row.level > 0,
                'Invalid technology link-power configuration',
                ErrorCode.GameConfig,
            )
            if (!definitions.has(row.type)) definitions.set(row.type, new Map())
            const levels = definitions.get(row.type)
            ensure(!levels.has(row.level), 'Duplicate link-power technology level', ErrorCode.GameConfig)
            levels.set(row.level, amount)
        }
        linkPowerTechnologies.set(rows, definitions)
    }
    let total = 0
    for (const [type, levels] of definitions) {
        const level = readDraftField(state, 'home')?.technology?.levels?.[type]?.level ?? 0
        ensure(Number.isSafeInteger(level) && level >= 0, 'Invalid learned link-power technology', ErrorCode.GameConfig)
        if (!level) continue
        ensure(levels.has(level), 'Learned link-power technology unavailable', ErrorCode.GameConfig)
        total += levels.get(level)
    }
    ensure(Number.isSafeInteger(total), 'Technology link-power overflow', ErrorCode.GameConfig)
    return total
}

const LINK_POWER_MAX = 0xffffffffffffffffn
function linkPowerValue(value) {
    ensure(
        typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value),
        'Invalid link-power balance',
        ErrorCode.GameConfig,
    )
    const result = BigInt(value)
    ensure(result <= LINK_POWER_MAX, 'Link-power overflow', ErrorCode.GameConfig)
    return result
}

// LOCAL ledger separates replaceable table-derived totals from independently
// acquired credits. Recalculating a level/technology never absorbs those credits.
export function syncLinkPower(tables, state) {
    const player = readDraftField(state, 'player')
    const initialTotal = initialLinkPower(tables),
        levelTotal = playerLevelLinkPower(tables, readDraftField(player, 'basic_info').lv),
        technologyTotal = String(technologyLinkPower(tables, state)),
        base = BigInt(initialTotal) + BigInt(levelTotal) + BigInt(technologyTotal),
        attrs = readDraftField(player, 'attr_infos').attrs,
        matches = attrs.filter((row) => row.attr_id === 22)
    ensure(matches.length <= 1, 'Duplicate link-power attribute', ErrorCode.GameConfig)
    const attr = matches[0],
        oldBalance = linkPowerValue(attr?.attr_val ?? '0'),
        old = readDraftField(state, 'linkPowerLedger')
    let extraTotal, legacyBalance
    if (old === undefined) {
        // A legacy mixed balance has no source history. Preserve its surplus
        // once and retain the observed value rather than inventing past grants.
        extraTotal = oldBalance > base ? oldBalance - base : 0n
        legacyBalance = String(oldBalance)
    } else {
        ensure([1, 2].includes(old?.version), 'Unsupported link-power ledger', ErrorCode.GameConfig)
        extraTotal = linkPowerValue(old.extraTotal)
        legacyBalance = old.legacyBalance
        linkPowerValue(legacyBalance)
        // v1 omitted CONNECT_POWER entirely. Validate its old mirror before
        // replacing the derived components; independent credits stay intact.
        const previousInitial = old.version === 1 ? 0n : linkPowerValue(old.initialTotal)
        const previous =
            previousInitial + linkPowerValue(old.levelTotal) + linkPowerValue(old.technologyTotal) + extraTotal
        ensure(
            previous <= LINK_POWER_MAX && attr && oldBalance === previous,
            'Link-power mirror mismatch',
            ErrorCode.GameConfig,
        )
    }
    const total = base + extraTotal
    ensure(total <= LINK_POWER_MAX, 'Link-power overflow', ErrorCode.GameConfig)
    const value = String(total),
        changed =
            !old ||
            old.version !== 2 ||
            old.initialTotal !== initialTotal ||
            old.levelTotal !== levelTotal ||
            old.technologyTotal !== technologyTotal ||
            attr?.attr_val !== value
    const next = {
        version: 2,
        initialTotal,
        levelTotal,
        technologyTotal,
        extraTotal: String(extraTotal),
        legacyBalance,
    }
    // Validation remains unconditional. Only the actual write detaches the
    // attribute domain or invalidates its committed transaction generation.
    if (
        !changed &&
        Object.keys(old).join('|') === Object.keys(next).join('|') &&
        Object.keys(next).every((key) => old[key] === next[key])
    )
        return false
    state.linkPowerLedger = next
    if (attr?.attr_val !== value) {
        const target = state.player.attr_infos.attrs
        if (attr) target.find((row) => row.attr_id === 22).attr_val = value
        else target.push({ attr_id: 22, attr_val: value })
    }
    return changed
}

export function creditLinkPower(tables, state, amount) {
    ensure(Number.isSafeInteger(amount) && amount > 0, 'Invalid link-power credit', ErrorCode.GameConfig)
    syncLinkPower(tables, state)
    const ledger = state.linkPowerLedger,
        extraTotal = linkPowerValue(ledger.extraTotal) + BigInt(amount),
        total =
            linkPowerValue(ledger.initialTotal) +
            linkPowerValue(ledger.levelTotal) +
            linkPowerValue(ledger.technologyTotal) +
            extraTotal
    ensure(total <= LINK_POWER_MAX, 'Link-power overflow', ErrorCode.GameConfig)
    ledger.extraTotal = String(extraTotal)
    state.player.attr_infos.attrs.find((row) => row.attr_id === 22).attr_val = String(total)
}
