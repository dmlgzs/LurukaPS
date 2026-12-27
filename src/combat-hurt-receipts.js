import { createHash } from 'node:crypto'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { maxBattleReportRows } from './combat-state.js'

const validIndex = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647
const sessionScopes = new WeakMap()
const tokenScopes = new Map()
const drafts = new WeakMap()
const resumeLimit = 32

export function combatSessionScope(c) {
    const token = c.combatSessionId ?? c.connectionKey
    const cached = sessionScopes.get(c)
    if (cached && cached.token === token) return cached.scope
    ensure(
        typeof token === 'string' && token.length > 0,
        'Combat report has no admitted connection',
        ErrorCode.GameConfig,
    )
    let scope = tokenScopes.get(token)
    if (!scope) {
        if (tokenScopes.size >= 256) tokenScopes.clear()
        scope = createHash('sha256').update(token).digest('hex')
        tokenScopes.set(token, scope)
    }
    sessionScopes.set(c, { token, scope })
    return scope
}

export function validateDamageReceipt(prior) {
    ensure(
        prior &&
            typeof prior === 'object' &&
            !Array.isArray(prior) &&
            Array.isArray(prior.ranges) &&
            Array.isArray(prior.order) &&
            prior.order.length <= 512 &&
            prior.recent &&
            typeof prior.recent === 'object' &&
            !Array.isArray(prior.recent) &&
            prior.ranges.every(
                (range, i) =>
                    Array.isArray(range) &&
                    range.length === 2 &&
                    validIndex(range[0]) &&
                    validIndex(range[1]) &&
                    range[0] <= range[1] &&
                    (i === 0 || prior.ranges[i - 1][1] + 1 < range[0]),
            ),
        'Stored combat damage receipts are malformed',
        ErrorCode.GameConfig,
    )
    return prior
}

// Current DamageService.AddDamageData allocates one counter for the entire
// client process. Keep all accepted ranges; the bounded recent payloads only
// diagnose conflicts and must never become the duplicate-retention window.
// Call only after actor and activation admission for an applicable event.
export function damageReceipt(previous, hurt) {
    return recordDamage(previous, hurt, false)
}

function recordDamage(previous, hurt, owned, draft, baseTime) {
    const index = hurt.dmg_inc_id ?? 0
    if (index === 0) return { duplicate: false, receipt: previous }
    ensure(validIndex(index), 'Invalid combat damage index')
    const prior = previous ?? { ranges: [], recent: {}, order: [] }
    // A request owns its copy after the first successful insert. Its own
    // subsequent inserts preserve the validated, sorted range invariant.
    if (previous && !owned) validateDamageReceipt(prior)
    const fingerprint = JSON.stringify([
        hurt.from_id,
        hurt.tar_id,
        hurt.skill_id ?? 0,
        hurt.hp_change ?? null,
        hurt.element_uniqueId ?? '0',
        hurt.element_tempId ?? 0,
        hurt.from_sp ?? null,
        hurt.tar_sp ?? null,
        hurt.delta_sp ?? null,
    ])
    // A fresh connection can legitimately restart the damage counter at 1.
    // Only the same timestamped hit in this combat can cross that boundary.
    // Do not insert a late duplicate into the new client's index namespace.
    let stamp
    if (draft && baseTime && baseTime !== '0') {
        const digest = createHash('sha256').update(baseTime + ':' + index + ':' + fingerprint)
        if (hurt.shield_chg?.length) digest.update(JSON.stringify(hurt.shield_chg))
        stamp = digest.digest('base64')
        // Compare with the checkpoint as it stood before this report. A new
        // row near the front must not evict a later retry in the same packet.
        if (draft.lookup ? draft.lookup.has(stamp) : draft.previous?.includes(stamp))
            return { duplicate: true, receipt: prior }
    }
    let lo = 0,
        hi = prior.ranges.length
    while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (prior.ranges[mid][1] < index) lo = mid + 1
        else hi = mid
    }
    if (prior.ranges[lo]?.[0] <= index) {
        ensure(
            prior.recent[index] === undefined || prior.recent[index] === fingerprint,
            'Conflicting combat damage index',
        )
        return { duplicate: true, receipt: prior }
    }
    const ranges = owned ? prior.ranges : prior.ranges.slice(),
        left = lo > 0 && ranges[lo - 1][1] + 1 === index,
        right = ranges[lo]?.[0] === index + 1
    if (left && right) ranges.splice(lo - 1, 2, [ranges[lo - 1][0], ranges[lo][1]])
    else if (left) ranges[lo - 1] = [ranges[lo - 1][0], index]
    else if (right) ranges[lo] = [index, ranges[lo][1]]
    else ranges.splice(lo, 0, [index, index])
    const recent = owned ? prior.recent : { ...prior.recent },
        order = owned ? prior.order : prior.order.slice()
    recent[index] = fingerprint
    order.push(index)
    if (order.length > 512) delete recent[order.shift()]
    if (stamp) {
        // Keep 32 recent hits or one complete burst, whichever is larger.
        // Only a large report grows the window. The next small one shrinks it.
        const { battle } = draft
        if (!draft.added) battle.resumeHits = draft.previous?.slice(1 - resumeLimit) ?? []
        const hits = battle.resumeHits
        if (hits.length >= resumeLimit && draft.added < resumeLimit) hits.shift()
        hits.push(stamp)
        draft.added++
    }
    return { duplicate: false, receipt: owned ? prior : { ranges, recent, order } }
}

export function combatHurtIsDuplicate(c, hurt, baseTime) {
    if ((hurt.dmg_inc_id ?? 0) === 0) return false
    ensure(
        typeof c.combatSessionId === 'string' && c.combatSessionId.length > 0,
        'Sequenced combat report has no admitted connection',
        ErrorCode.GameConfig,
    )
    const battle = c.state.combat,
        scope = combatSessionScope(c),
        saved = battle.hurt_receipts,
        prior = saved?.scope === scope ? saved.receipt : undefined
    let draft = drafts.get(c)
    if (
        !draft ||
        draft.battle !== battle ||
        draft.saved !== saved ||
        draft.receipt !== prior ||
        draft.baseTime !== baseTime ||
        draft.added >= maxBattleReportRows
    ) {
        const previous = battle.resumeHits
        draft = {
            battle,
            saved,
            receipt: prior,
            baseTime,
            previous,
            lookup: previous?.length > resumeLimit ? new Set(previous) : null,
            owned: false,
            added: 0,
        }
        drafts.set(c, draft)
    }
    const result = recordDamage(prior, hurt, draft.owned, draft, baseTime)
    if (result.duplicate) return true
    // Only a successful first insertion detaches the request's working copy.
    if (result.receipt !== prior) {
        battle.hurt_receipts = { scope, receipt: result.receipt }
        draft.saved = battle.hurt_receipts
        draft.receipt = result.receipt
        draft.owned = true
    }
    return false
}
