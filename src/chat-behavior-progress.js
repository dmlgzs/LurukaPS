import policy from '../configs/chat-behavior-policy.json' with { type: 'json' }
import { markAchievementSource, readDraftField } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const positive = (v) => uint(v) && v > 0
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const warned = new Set()
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.userApproved === true &&
        policy.officiallyVerified === false &&
        policy.condition === 15086 &&
        policy.worldText === 'condition-selector-1-content-0-to-network-world-2-text-0' &&
        policy.emoji === 'condition-selector-0-content-2-to-any-existing-legal-channel' &&
        policy.source === 'successfully-inserted-current-AddChat-message-order' &&
        policy.history === 'new-accepted-messages-only-no-backfill',
    'Invalid chat behavior policy',
    ErrorCode.GameConfig,
)
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn(
        '[chat-behavior] ' + JSON.stringify({ reason, action: 'preserve-unknown-statistic-allow-normal-chat' }),
    )
}
function progress(state) {
    const value = readDraftField(state, 'chatBehaviorProgress'),
        owner = state.player.basic_info.id
    if (value === undefined) return { version: 1, owner_id: owner, world_text: 0, emoji: 0, last_order: 0 }
    if (
        !object(value) ||
        value.version !== 1 ||
        value.owner_id !== owner ||
        ![value.world_text, value.emoji, value.last_order].every(uint)
    ) {
        diagnose('unverifiable-chat-behavior')
        return null
    }
    return value
}
export function chatBehaviorRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens.every(uint) &&
        tokens[0] === 15086 &&
        positive(tokens[3]) &&
        ((tokens[1] === 1 && tokens[2] === 0) || (tokens[1] === 0 && tokens[2] === 2)) &&
        tables.find('common_condition', 15086)?.name === 'SpeakInWorld'
    )
}
export function chatBehaviorValue(tables, state, tokens) {
    if (!chatBehaviorRule(tables, tokens)) return null
    const saved = progress(state)
    return saved ? Math.min(tokens[3], saved[tokens[2] === 2 ? 'emoji' : 'world_text']) : null
}
// info is the original appendChat result, after channel, receiver, cosmetic
// and emoji validation. Its AUTOINCREMENT order is reused, never regenerated.
export function recordAcceptedChatBehavior(c, channel, info) {
    const field = info.type === 2 ? 'emoji' : channel === 2 && info.type === 0 ? 'world_text' : null
    if (!field) return false
    if (![0, 1, 2, 3].includes(channel) || !positive(info.order) || info.player_id !== c.id) {
        diagnose('missing-accepted-chat-source')
        return false
    }
    const saved = progress(c.state)
    if (!saved || info.order <= saved.last_order) return false
    const value = Math.min(0xffffffff, saved[field] + 1)
    c.state.chatBehaviorProgress = { ...saved, [field]: value, last_order: info.order }
    if (value !== saved[field]) markAchievementSource(c.state, 'chat-behavior')
    return true
}
