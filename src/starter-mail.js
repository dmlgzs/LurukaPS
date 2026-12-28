import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { validateRewardDefinitions } from './reward-definitions.js'

const b64 = (value) => Buffer.from(value, 'utf8').toString('base64')
const STARTER_MAIL_SENDER_BASE64 = 'RGltb2xl'
const STARTER_MAIL_CONTENT_BASE64 =
    'THVydWthUFMg5piv55So5LqO5a2m5Lmg56CU56m25Y2P6K6u5a6e546w55qE5YWN6LS55byA5rqQ6L2v5Lu244CC5aaC5p6c5L2g5piv5LuY6LS56LSt5Lmw55qE77yM6YKj5L2g5bey57uP6KKr6aqX5LqG44CCTHVydWthUFMgaXMgZnJlZSBhbmQgb3Blbi1zb3VyY2Ugc29mdHdhcmUgaW50ZW5kZWQgZm9yIGxlYXJuaW5nIGFuZCBwcm90b2NvbCByZXNlYXJjaC4gSWYgeW91IHBhaWQgZm9yIGl0LCB5b3UgaGF2ZSBiZWVuIHNjYW1tZWQuCuS6sueIseeahOaYn+S4tOiAhe+8jOi/meaYr+S4uuS9oOWHhuWkh+eahOWQr+eoi+eJqei1hO+8jOivt+afpeaUtuOAggpEZWFyIFN0YXJib3JuLCBwbGVhc2UgYWNjZXB0IHRoZXNlIHN1cHBsaWVzIHRvIGhlbHAgeW91IGVtYmFyayBvbiB5b3VyIGpvdXJuZXkuCgpHaXRIdWI6IGh0dHBzOi8vZ2l0aHViLmNvbS9kbWxnenMvTHVydWthUFMK'

export const STARTER_WELCOME_REWARDS = Object.freeze([
    { itemtype: 10, itemid: 901, itemnum: 6480000 },
    { itemtype: 10, itemid: 1, itemnum: 8888888 },
    { itemtype: 3, itemid: 501001, itemnum: 2000 },
    { itemtype: 3, itemid: 501002, itemnum: 2000 },
    { itemtype: 3, itemid: 501000, itemnum: 2000 },
])

export function starterWelcomeMail(tables, accountId, createdAt = Math.floor(Date.now() / 1000)) {
    ensure(
        Number.isSafeInteger(accountId) && accountId > 0 && accountId <= 0xffffffff,
        'Invalid starter mail owner',
        ErrorCode.GameConfig,
    )
    ensure(
        Number.isSafeInteger(createdAt) && createdAt >= 0 && createdAt <= 0xffffffff,
        'Invalid starter mail time',
        ErrorCode.GameConfig,
    )
    validateRewardDefinitions(tables, STARTER_WELCOME_REWARDS)
    // 0x4000... is reserved locally for the one deterministic new-account
    // mail; gift-code mails use the separate 0x8000... namespace.
    const guid = String((1n << 62n) | BigInt(accountId))
    return {
        guid,
        createtm: createdAt,
        effecttm: 0,
        template_id: 0,
        sender_id: STARTER_MAIL_SENDER_BASE64,
        title: 'VGhhbmtzIGZvciB1c2luZyBMdXJ1a2FQUw==',
        content: STARTER_MAIL_CONTENT_BASE64,
        reward: { rewards: structuredClone(STARTER_WELCOME_REWARDS) },
        fetch: false,
        read: false,
        collect: false,
        is_delete: false,
    }
}
