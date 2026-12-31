import policy from '../configs/pet-catch-policy.json' with { type: 'json' }
import { addItems } from './inventory.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { campaignReceiptMillis } from './solo-campaign-time.js'

// Only in-flight cards live here. A login refunds unconsumed reservations
// from durable receipts, so a timer must never survive its connection.
const index = 'capture.pending'
const ttl = policy.reservation.onlineSeconds * 1000
ensure(Number.isSafeInteger(ttl) && ttl > 0, 'Invalid catch reservation duration', ErrorCode.GameConfig)

export function pendingThrows(c) {
    const cached = c.readProjection?.(index)
    if (cached && cached.next === c.state.nextCatchKey && cached.entries.length) return cached
    const cards = c.state.petCatchCards,
        entries = []
    const now = campaignReceiptMillis(c)
    // Cold lookup for an old index. Give an untracked throw its full window
    // instead of guessing how long the previous clock was paused.
    if ((!cached || cached.next !== c.state.nextCatchKey) && cards)
        for (const key in cards)
            if (cards[key].state === 'reserved') entries.push({ key: Number(key), deadline: now + ttl })
    return { map: c.state.world.map_id, pausedAt: c.state.world.pause?.operate ? now : null, entries }
}
export function stageThrow(c, pending, key) {
    const deadline = (pending.pausedAt ?? campaignReceiptMillis(c)) + ttl
    c.stageProjection?.(index, {
        ...pending,
        next: c.state.nextCatchKey,
        entries: [...pending.entries, { key, deadline }],
    })
}
export function closeReservation(c, key) {
    const saved = c.readProjection?.(index)
    if (saved && saved.next === c.state.nextCatchKey)
        c.stageProjection?.(index, { ...saved, entries: saved.entries.filter((entry) => entry.key !== key) })
}
export function requireLiveThrow(c, key) {
    const pending = c.readProjection?.(index)
    const entry = pending?.entries.find((item) => item.key === key)
    if (entry)
        ensure(
            pending.map === c.state.world.map_id && (pending.pausedAt ?? campaignReceiptMillis(c)) < entry.deadline,
            'Catch reservation expired',
            ErrorCode.CatchParamErr,
        )
}
export function pauseCatchThrows(c) {
    const pending = c.readProjection?.(index)
    if (!pending?.entries.length) return
    const paused = !!c.state.world.pause?.operate
    if (paused === (pending.pausedAt != null)) return
    const now = campaignReceiptMillis(c)
    if (paused) c.stageProjection(index, { ...pending, pausedAt: now })
    else {
        const elapsed = Math.max(0, now - pending.pausedAt)
        c.stageProjection(index, {
            ...pending,
            pausedAt: null,
            entries: pending.entries.map(({ key, deadline }) => ({ key, deadline: deadline + elapsed })),
        })
    }
}

function expired(state, pending, now) {
    return (
        pending?.entries.length &&
        (state.world.map_id !== pending.map || (pending.pausedAt ?? now) >= pending.entries[0].deadline)
    )
}
export function dueCatchThrows(session, state, now) {
    const owner = session.requestProjectionOwner
    if (!owner || owner.id !== session.id || owner.token !== session.token) return
    const pending = session.requestProjections?.get(index)
    return expired(state, pending, now) ? pending : undefined
}

// The saved receipt, not the timer, authorizes a refund. A late 11223
// cancellation sees a terminal receipt and gets item_id zero.
function refund(state, pending, now, granted, notify) {
    const entries = []
    for (const entry of pending.entries) {
        const { key, deadline } = entry
        if (state.world.map_id === pending.map && (pending.pausedAt ?? now) < deadline) {
            entries.push(entry)
            continue
        }
        const card = state.petCatchCards?.[key]
        if (card?.state !== 'reserved') continue
        addItems(state, [{ itemid: card.item_id, itemnum: 1 }], granted)
        card.state = 'refunded'
        // 11225 uses signed int32 for the same bits as 11223's uint32.
        notify({ catch_key: key | 0, item_id: card.item_id })
    }
    return { ...pending, entries }
}
export function refundTransferredThrows(c) {
    const pending = c.readProjection(index)
    if (!pending?.entries.length || pending.map === c.state.world.map_id) return
    const next = refund(c.state, pending, campaignReceiptMillis(c), undefined, (notice) =>
        c.push('CSProtoCatchKeyExpireNtf', notice),
    )
    c.stageProjection(index, { ...next, map: c.state.world.map_id, pausedAt: null })
}
export function tickCatchThrows(game, session, state, now, pending, packets) {
    const granted = new Map(),
        notices = []
    const next = refund(state, pending, now, granted, (notice) => notices.push(notice))
    if (granted.size)
        packets.push(game.packet('CSProtoSyncPlayerData', { sbag_infos: { items: [...granted.values()] } }))
    for (const notice of notices) packets.push(game.packet('CSProtoCatchKeyExpireNtf', notice))
    // Called only after the inventory and all packets commit successfully.
    return () => {
        if (session.requestProjections?.get(index) === pending) session.requestProjections.set(index, next)
    }
}
export function clearThrowTimers(session) {
    session.requestProjections?.delete(index)
}
