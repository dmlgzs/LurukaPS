import policy from '../configs/chat-special-meme-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'
import { markAchievementSource, readDraftField } from './dirty-rows.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    positive = (v) => uint(v) && v > 0,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    models = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[chat-special-meme] ' + JSON.stringify({ reason, action: 'preserve-statistic-allow-normal-chat' }),
        )
    } catch {}
}
function syntax(tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 16025 &&
        positive(tokens[1]) &&
        tokens[1] <= policy.maximumTrackedPeers
    )
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    let result = null
    try {
        if (
            policy.version !== 1 ||
            policy.origin !== 'LOCAL' ||
            policy.enabled !== true ||
            policy.condition !== 16025 ||
            policy.conditionName !== 'SendSpecialMemes' ||
            policy.source !== 'accepted-private-chat-emoji-to-current-friend' ||
            policy.amount !== 'distinct-recipients-at-accepted-message-time' ||
            policy.history !== 'new-accepted-messages-only-no-backfill' ||
            policy.capacity !== 'current-condition-target' ||
            !positive(policy.maximumTrackedPeers) ||
            policy.maximumTrackedPeers > 4096 ||
            !positive(policy.emojiGroup) ||
            typeof policy.resourcePrefix !== 'string' ||
            !policy.resourcePrefix ||
            tables.find('common_condition', 16025)?.name !== policy.conditionName ||
            tables.find('common_condition', 16025)?.type !== 0 ||
            !tables.get('chat_emoji_group').some((r) => r.groupId === policy.emojiGroup)
        )
            throw Error('current source')
        const rows = tables.get('chat_emoji').filter((r) => r.groupId === policy.emojiGroup),
            targets = new Set()
        if (
            !rows.length ||
            rows.some(
                (r) =>
                    !positive(r.id) || typeof r.resource !== 'string' || !r.resource.startsWith(policy.resourcePrefix),
            )
        )
            throw Error('current named emoji group')
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition)) if (syntax(leaf)) targets.add(leaf[1])
        if (!targets.size) throw Error('current condition targets')
        result = { emojis: new Set(rows.map((r) => r.id)), capacity: Math.max(...targets) }
    } catch {
        diagnose('current-special-meme-source-unavailable')
    }
    models.set(tables, result)
    return result
}
function progress(state) {
    const r = readDraftField(state, 'chatSpecialMemeProgress'),
        owner = state.player.basic_info.id
    if (!positive(owner)) {
        diagnose('invalid-statistic-owner')
        return null
    }
    if (r === undefined) return { version: 1, owner_id: owner, peers: [], last_order: 0 }
    if (
        !object(r) ||
        r.version !== 1 ||
        r.owner_id !== owner ||
        !uint(r.last_order) ||
        !Array.isArray(r.peers) ||
        r.peers.length > policy.maximumTrackedPeers ||
        r.peers.some((id) => !positive(id) || id === owner) ||
        new Set(r.peers).size !== r.peers.length ||
        (r.peers.length > 0 && r.last_order === 0)
    ) {
        diagnose('invalid-special-meme-progress')
        return null
    }
    return r
}
export const chatSpecialMemeRule = (tables, tokens) => syntax(tokens) && !!model(tables)
export function chatSpecialMemeValue(tables, state, tokens) {
    if (!chatSpecialMemeRule(tables, tokens)) return null
    const r = progress(state)
    return r ? Math.min(tokens[1], r.peers.length) : null
}
// id comes from this request's validated emoji preparation. info is its
// successful SQL append result, not a recent list or a reconstructed history.
export function recordAcceptedSpecialMeme(c, channel, peer, info, emojiId) {
    if (channel !== 0 || info.type !== 2 || !positive(peer) || peer === c.id) return false
    const config = model(c.tables)
    if (!config?.emojis.has(emojiId)) return false
    const saved = progress(c.state)
    if (!saved || saved.peers.length >= config.capacity || saved.peers.includes(peer)) return false
    const friends = readDraftField(c.state, 'friends') ?? []
    if (
        !Array.isArray(friends) ||
        friends.some((id) => !positive(id) || id === c.id) ||
        new Set(friends).size !== friends.length
    ) {
        diagnose('invalid-current-friend-source')
        return false
    }
    if (!friends.includes(peer)) return false
    if (info.player_id !== c.id || !positive(info.order) || info.order <= saved.last_order) {
        diagnose('missing-accepted-message-source')
        return false
    }
    c.state.chatSpecialMemeProgress = { ...saved, peers: [...saved.peers, peer], last_order: info.order }
    markAchievementSource(c.state, 'chat-special-meme')
    return true
}
