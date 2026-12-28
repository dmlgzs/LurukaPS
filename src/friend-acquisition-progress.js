import policy from '../configs/friend-acquisition-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'
import { markAchievementSource, readDraftField } from './dirty-rows.js'
import { createOwnedPeerSetReader } from './peer-set-progress.js'

const positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff,
    models = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[friend-acquisition] ' +
                JSON.stringify({ reason, action: 'preserve-statistic-allow-normal-friend-operation' }),
        )
    } catch {}
}
const progress = createOwnedPeerSetReader({
    field: 'friendAcquisitionProgress',
    maximum: policy.maximumTrackedPeers,
    invalid: () => diagnose('invalid-friend-acquisition-progress'),
})
function syntax(tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 15088 &&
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
            policy.userApproved !== true ||
            policy.selectedOption !== 'A' ||
            policy.condition !== 15088 ||
            policy.conditionName !== 'HaveFriends' ||
            policy.source !== 'accepted-mutual-friend-additions-for-both-owners' ||
            policy.amount !== 'distinct-new-successfully-added-peers' ||
            policy.deletion !== 'retain-count' ||
            policy.readdition !== 'no-extra-count-for-same-peer' ||
            policy.history !== 'new-acceptances-only-no-backfill' ||
            policy.capacity !== 'current-condition-target' ||
            !positive(policy.maximumTrackedPeers) ||
            policy.maximumTrackedPeers > 4096 ||
            tables.find('common_condition', 15088)?.name !== policy.conditionName ||
            tables.find('common_condition', 15088)?.type !== 0
        )
            throw Error('friend policy')
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition)) if (syntax(leaf)) targets.add(leaf[1])
        if (!targets.size) throw Error('friend targets')
        result = { capacity: Math.max(...targets) }
    } catch {
        diagnose('current-friend-acquisition-source-unavailable')
    }
    models.set(tables, result)
    return result
}
export const friendAcquisitionRule = (tables, tokens) => syntax(tokens) && !!model(tables)
export function friendAcquisitionValue(tables, state, tokens, facts) {
    if (!friendAcquisitionRule(tables, tokens)) return null
    const key = 'friend-acquisition-count:' + state.player.basic_info.id
    if (!facts?.has(key)) {
        const saved = progress(state),
            value = saved ? saved.peers.length : null
        if (!facts) return value === null ? null : Math.min(tokens[1], value)
        facts.set(key, value)
    }
    const value = facts.get(key)
    return value === null ? null : Math.min(tokens[1], value)
}
// additions is produced only by this transaction's accepted Add2FriendList
// entries. A current roster, application or login snapshot is not this source.
export function recordAcceptedFriendAdditions(c, additions) {
    const config = model(c.tables),
        saved = config && progress(c.state)
    if (!saved || saved.peers.length >= config.capacity) return false
    const friends = readDraftField(c.state, 'friends')
    if (
        c.id !== c.state.player.basic_info.id ||
        !Array.isArray(additions) ||
        !additions.length ||
        additions.some((id) => !positive(id) || id === c.id) ||
        !Array.isArray(friends) ||
        additions.some((id) => !friends.includes(id))
    ) {
        diagnose('missing-accepted-mutual-friend-source')
        return false
    }
    const next = new Set(saved.peers)
    for (const peer of additions) {
        if (next.size >= config.capacity) break
        next.add(peer)
    }
    if (next.size === saved.peers.length) return false
    c.state.friendAcquisitionProgress = { ...saved, peers: [...next] }
    markAchievementSource(c.state, 'friend-acquisition')
    return true
}
