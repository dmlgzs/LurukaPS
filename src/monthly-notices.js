import { readDraftField } from './dirty-rows.js'
import { mailEffectValid } from './mail-lifetime.js'
import policy from '../configs/monthly-card-policy.json' with { type: 'json' }

const catalogs = new WeakMap()

// A missing optional notice must never block login, purchases or daily rewards.
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    let result = null
    try {
        const days = Number(tables.get('mall_game').find((x) => x.title === 'MONTHLY_CARD_MAIL_TIME')?.value)
        const capacity = Number(tables.get('game').find((x) => x.title === 'MAIL_LIMITS')?.value)
        if (!Number.isSafeInteger(days) || days <= 0 || !Number.isSafeInteger(capacity) || capacity <= 0)
            throw Error('invalid mail timing or capacity')
        const cards = new Map()
        for (const row of tables.get('monthly_card')) {
            const remind = tables.find('mail', row.remindMail),
                expire = tables.find('mail', row.expireMail)
            if (!remind || !expire) {
                console.warn('[monthly-notice] missing templates for card', row.id)
                continue
            }
            cards.set(row.id, { sdk: row.purchaseSdkID, remind: remind.id, expire: expire.id })
        }
        result = { lead: days * 86400, capacity, cards }
    } catch (error) {
        console.warn('[monthly-notice]', error.message)
    }
    catalogs.set(tables, result)
    return result
}

export function monthlyNoticeDue(tables, state, now) {
    const card = readDraftField(state, 'monthlyCard')
    if (
        !policy.notices.enabled ||
        !card ||
        !Number.isSafeInteger(card.end_time) ||
        card.end_time <= 0 ||
        card.expiry_notice_end === card.end_time ||
        card.notice_retry_at > now
    )
        return false
    if (now < card.end_time && card.reminder_notice_end === card.end_time) return false
    const data = catalog(tables)
    const templates = data?.cards.get(card.config_id)
    return !!templates && templates.sdk === card.purchase_sdk_id && now >= card.end_time - data.lead
}

export function deliverMonthlyNotice(tables, state, now) {
    if (!monthlyNoticeDue(tables, state, now)) return false
    const card = readDraftField(state, 'monthlyCard')
    const data = catalog(tables),
        templates = data.cards.get(card.config_id)
    // Only the current term is eligible. Offline expiry supersedes its reminder.
    const expired = now >= card.end_time
    const receipt = expired ? 'expiry_notice_end' : 'reminder_notice_end'
    const template_id = expired ? templates.expire : templates.remind
    // Per-mailbox namespace distinct from welcome, gift code and admin mail.
    const guid = String(0xc000000000000000n | (BigInt(card.end_time) << 1n) | BigInt(expired))
    const mail = state.mail
    if (mail.some((row) => row.guid === guid)) {
        state.monthlyCard = { ...card, [receipt]: card.end_time }
        return false
    }
    if (
        mail.length >= data.capacity &&
        mail.filter((m) => !m.is_delete && mailEffectValid(m, now)).length >= data.capacity
    ) {
        state.monthlyCard = { ...card, notice_retry_at: now + policy.notices.fullRetrySeconds }
        return false
    }
    state.mail = [
        ...mail,
        {
            guid,
            createtm: now,
            effecttm: 0,
            template_id,
            args: [],
            reward: { rewards: [] },
            fetch: false,
            read: false,
            collect: false,
            is_delete: false,
        },
    ]
    state.monthlyCard = { ...card, [receipt]: card.end_time }
    return true
}
