import { markAchievementSource } from './dirty-rows.js'
import { mailGuid } from './mail-lifetime.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const warned = new Set()
function warn(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[mail-received] ' + JSON.stringify({ reason, action: 'preserve-data-continue-mail' }))
    } catch {
        // Optional achievement statistics must not stop valid mail delivery.
    }
}
function receivedValue(receipt) {
    if (receipt === undefined) return 0
    let valid = false
    try {
        valid =
            receipt &&
            !Array.isArray(receipt) &&
            receipt.version === 1 &&
            receipt.mail_id === mailGuid(receipt.mail_id) &&
            uint(receipt.template_id) &&
            receipt.template_id > 0 &&
            uint(receipt.received_at)
    } catch {
        // Keep unknown/corrupt optional statistics for diagnosis, not repair.
    }
    if (valid) return 1
    warn('invalid-birthday-receipt')
    return null
}
export function observeBirthdayMail(tables, state, mail, now) {
    const root = state.mailboxV1
    if (root.receivedBirthday !== undefined) {
        receivedValue(root.receivedBirthday)
        return
    }
    if (!uint(mail.template_id) || !mail.template_id) return
    let template
    try {
        template = tables.find('mail', mail.template_id)
    } catch {
        warn('mail-template-unavailable')
        return
    }
    // TDMail.type/EMailTypes.Birthday=3 is not MailCategory.REWARD=3.
    // The caller has already validated visibility and the exact uint64 ID.
    if (template?.id !== mail.template_id || template.type !== 3) return
    markAchievementSource(state, 'birthday-mail')
    root.receivedBirthday = { version: 1, mail_id: mail.mail_id, template_id: template.id, received_at: now }
}
export function birthdayMailRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 5 &&
        tokens[0] === 16040 &&
        tokens[1] === 3 &&
        tokens[2] === 0 &&
        tokens[3] === 0 &&
        tokens[4] === 1 &&
        tables.find('common_condition', 16040)?.name === 'GetMailTypeTitleID'
    )
}
export function birthdayMailValue(tables, state, tokens) {
    return birthdayMailRule(tables, tokens) ? receivedValue(state.mailboxV1?.receivedBirthday) : null
}
// TODO: automatic birthday delivery has no verified current date/template/
// reward producer. Do not synthesize letters or rewards from this condition.
