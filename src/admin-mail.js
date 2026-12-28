import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { mailEffectValid, mailGuid } from './mail-lifetime.js'
import { splitEquipmentMail } from './mail-equipment.js'
import { validateRewardDefinitions } from './reward-definitions.js'

const DAY = 86400
const MAX_DAYS = 3650
// Same bound as configured gift-code mail.
const MAX_ATTACHMENTS = 100
const encode = (value) => Buffer.from(value, 'utf8').toString('base64')

export class AdminMailError extends Error {
    constructor(message, status = 400) {
        super(message)
        this.status = status
    }
}
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}
export function adminMailLimits(tables) {
    const value = (title) => {
        const number = Number(tables.get('game').find((row) => row.title === title)?.value)
        ensure(Number.isSafeInteger(number) && number > 0, `Missing mail limit ${title}`, ErrorCode.MailConfigError)
        return number
    }
    return {
        sender: value('MAIL_SENDER_MAX_LEN'),
        title: value('MAIL_TITLE_MAX_LEN'),
        content: value('MAIL_CONTENT_MAX_LEN'),
        capacity: value('MAIL_LIMITS'),
        attachments: MAX_ATTACHMENTS,
        days: MAX_DAYS,
    }
}
// find(type, id) returns the panel's resource row, so mail offers exactly the
// resources that can be granted directly.
export function parseAdminMail(tables, input, find) {
    check(input && typeof input === 'object' && !Array.isArray(input), '邮件内容格式无效')
    const limits = adminMailLimits(tables)
    const text = (key, label, required) => {
        const raw = input[key] ?? ''
        check(typeof raw === 'string' && !raw.includes('\0') && raw.isWellFormed(), `${label}格式无效`)
        const value = raw.replace(/\r\n?/g, '\n').trim()
        check(value || !required, `请填写${label}`)
        check(value.length <= limits[key], `${label}不能超过 ${limits[key]} 个字符`)
        return value
    }
    const sender = text('sender', '发件人', true),
        title = text('title', '标题', true),
        content = text('content', '正文', false)
    // The client's mailArgsParser removes every {…} group from the body and
    // interprets it as a parameter, so the text would silently disappear.
    check(!/\{[^]*?\}/.test(content), '正文不能包含成对的花括号 { }，客户端会隐藏其中的内容')
    const days = input.days ?? 0
    check(Number.isSafeInteger(days) && days >= 0 && days <= MAX_DAYS, `有效期应为 0（永久）至 ${MAX_DAYS} 天`)
    const attachments = input.attachments ?? []
    check(Array.isArray(attachments) && attachments.length <= MAX_ATTACHMENTS, `附件不能超过 ${MAX_ATTACHMENTS} 种`)
    const seen = new Set()
    const rewards = attachments.map((row) => {
        const { type: itemtype, id: itemid, count: itemnum } = row ?? {}
        check(
            [itemtype, itemid, itemnum].every((value) => Number.isSafeInteger(value) && value > 0),
            '附件的类型、ID 或数量无效',
        )
        const resource = find(itemtype, itemid)
        check(resource, `附件 ${itemtype}:${itemid} 不在可发放的资源中`)
        check(!seen.has(`${itemtype}:${itemid}`), `附件「${resource.name}」重复，请合并数量`)
        seen.add(`${itemtype}:${itemid}`)
        const reward = { itemtype, itemid, itemnum }
        validate(tables, [reward], `附件「${resource.name}」不能通过邮件发放，或数量超过上限`)
        return reward
    })
    if (rewards.length) validate(tables, rewards, '同类附件的总数超过上限')
    check(content || rewards.length, '正文和附件不能同时为空')
    return { sender, title, content, days, rewards }
}
function validate(tables, rewards, message) {
    try {
        validateRewardDefinitions(tables, rewards)
    } catch (error) {
        if (!Number.isInteger(error.code)) throw error
        throw new AdminMailError(message)
    }
}
export function appendAdminMail(tables, state, store, mail, now) {
    ensure(Array.isArray(state.mail), 'Saved mail collection is malformed', ErrorCode.MailConfigError)
    const duration = mail.days * DAY
    ensure(now + duration <= 0xffffffff, 'Administrative mail lifetime overflows', ErrorCode.MailConfigError)
    const { capacity } = adminMailLimits(tables),
        parts = splitEquipmentMail(tables, mail.rewards)
    const used = state.mail.filter((row) => !row.is_delete && mailEffectValid(row, now)).length
    check(used + parts.length <= capacity, `玩家邮箱已有 ${used} 封邮件，需要 ${parts.length} 个空位，请先清理`, 409)
    // 0xa000... is a separate local namespace: starter mail uses 0x4000... and
    // gift-code mail 0x8000... plus a uint32 sequence.
    const ids = new Set(state.mail.map((row) => mailGuid(row.guid, false, ErrorCode.MailConfigError)))
    const common = {
        createtm: now,
        effecttm: duration,
        // Template 0 makes the client show the sender, title and body as sent.
        template_id: 0,
        sender_id: encode(mail.sender),
        title: encode(mail.title),
        content: encode(mail.content),
        fetch: false,
        read: false,
        collect: false,
        is_delete: false,
    }
    const saved = parts.map((rewards) => {
        const guid = String(0xa000000000000000n + BigInt(store.nextSequence('admin-mail')))
        ensure(!ids.has(guid), 'Administrative mail identity collision', ErrorCode.MailConfigError)
        ids.add(guid)
        return { ...common, guid, reward: { rewards } }
    })
    state.mail.push(...saved)
    return saved
}
