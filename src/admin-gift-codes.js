import { AdminMailError } from './admin-mail.js'

const DAY = 86400
const CODE_LENGTH = 20
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
function check(ok, message, status) {
    if (!ok) throw new AdminMailError(message, status)
}
export const giftCodeLevelLimit = (tables) => Math.max(...tables.get('player_level').map((row) => row.id))

// The reward arrives as a mail, so its text and attachments follow the panel's
// mail rules; parseMail applies them.
export function parseGiftCode(tables, input, parseMail) {
    check(input && typeof input === 'object' && !Array.isArray(input), '兑换码内容格式无效')
    const { code, startsAt = 0, endsAt = 0, minimumLevel = 0, maxRedemptions = 0 } = input
    check(typeof code === 'string' && code, '请填写兑换码')
    check(code.length <= CODE_LENGTH, `兑换码不能超过 ${CODE_LENGTH} 个字符`)
    // Redemption compares the exact text, so an invisible character could never be typed.
    check(/^[^\s\p{C}]+$/u.test(code), '兑换码不能包含空格、换行或不可见字符')
    check(uint(startsAt) && uint(endsAt), '开始或结束时间无效')
    check(!endsAt || endsAt > startsAt, '结束时间必须晚于开始时间')
    const maximum = giftCodeLevelLimit(tables)
    check(uint(minimumLevel) && minimumLevel <= maximum, `最低等级应为 0（不限）至 ${maximum}`)
    check(uint(maxRedemptions), '总次数上限应为 0（不限）至 4294967295 的整数')
    const { sender, title, content, days, rewards } = parseMail(input)
    check(rewards.length, '请至少添加一种奖励')
    return {
        code,
        starts_at: startsAt,
        ends_at: endsAt,
        minimum_level: minimumLevel,
        max_redemptions: maxRedemptions,
        mail: { sender, title, content, duration: days * DAY },
        rewards,
    }
}
// Same order as redemption; `now` is the game clock.
function status(row, now, redeemed) {
    if (!row.enabled) return 'disabled'
    if (row.ends_at && now >= row.ends_at) return 'expired'
    if (now < row.starts_at) return 'pending'
    return row.max_redemptions && redeemed >= row.max_redemptions ? 'full' : 'active'
}
export function giftCodeView(row, now, redeemed, find) {
    const { sender, title, content, duration } = row.mail
    return {
        id: row.id,
        code: row.code,
        enabled: row.enabled,
        revision: row.revision,
        status: status(row, now, redeemed),
        redeemed,
        createdAt: row.created_at,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        minimumLevel: row.minimum_level,
        maxRedemptions: row.max_redemptions ?? 0,
        sender,
        title,
        content,
        days: duration / DAY,
        attachments: row.rewards.map(({ itemtype: type, itemid: id, itemnum: count }) => {
            const { name, categoryName, rarity } = find(type, id) ?? { name: `未知资源 ${type}:${id}` }
            return { type, id, count, name, categoryName, rarity }
        }),
    }
}
