import policy from '../configs/pet-handbook-report-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards, grantRewards } from './rewards.js'
import { displayRewards } from './reward-display.js'
import { rewardSource } from './reward-source.js'
import { preparePetHandbook, markHandbookDirty } from './pet-handbook.js'
import { parsePetGuid } from './pet-guid.js'
import { takePermanentPetAcquisitions } from './pet-acquisition-context.js'
import { recordHandbookObtain } from './pet-handbook-obtains.js'

const valid = (condition, text) => ensure(condition, text, ErrorCode.GameConfig)
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

export function settlePetHandbookReports(tables, state) {
    const events = takePermanentPetAcquisitions(state)
    if (!events.length) return false
    valid(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.officiallyVerified === false &&
            policy.approved === true &&
            policy.historyBackfill === false,
        'Invalid pet handbook report policy',
    )
    ensure(policy.enabled === true, 'Pet handbook reports are disabled', ErrorCode.FunctionClosed)
    valid(
        policy.sources?.join(',') === 'capture,hatch,evolution,ordinary-reward,current-gm-command',
        'Unknown pet handbook report source policy',
    )
    let changed = false
    for (const event of events) {
        const identity = parsePetGuid(event.guid)
        valid(
            identity.type === 2 && identity.ownerId === state.player.basic_info.id,
            'Invalid acquired handbook pet identity',
        )
        const row = tables.find('pet', event.configId)
        ensure(row, 'Acquired handbook pet configuration is missing', ErrorCode.PetConfNotExist)
        if (row.iconographyshow !== 1 || !row.iconographyTaskId) continue
        const cap = row.iconographyreporttimes
        valid(uint(cap), 'Invalid pet handbook report limit')
        preparePetHandbook(tables, state, { only: [event.configId] })
        const previous = state.petHandbook?.[event.configId],
            count = previous?.report_reward_times ?? 0
        valid(previous && uint(count), 'Invalid saved pet handbook report count')
        const obtained = recordHandbookObtain(previous, event.source)
        state.petHandbook[event.configId] = obtained
        markHandbookDirty(state, event.configId)
        changed = true
        // A zero payment limit is not a zero acquisition limit. These are
        // independent client fields, including for current story species.
        if (!cap) continue
        valid(count <= cap, 'Invalid saved pet handbook report count')
        ensure(
            !String(row.iconographyreportnormalreward ?? '').trim(),
            'Post-limit pet report rewards require support',
            ErrorCode.FunctionClosed,
        )
        const rewards = parseRewards(row.iconographyreportreward)
        valid(rewards.length === cap, 'Pet handbook report reward count does not match its limit')
        ensure(
            rewards.every((r) => r.itemtype === 10),
            'Pet handbook report instance rewards require support',
            ErrorCode.FunctionClosed,
        )
        if (count === cap) continue
        const granted = grantRewards(tables, state, [rewards[count]])
        state.petHandbook[event.configId] = { ...obtained, report_reward_times: count + 1 }
        const pending = state.petHandbookReportPending ?? []
        valid(Array.isArray(pending), 'Invalid pending handbook reports')
        state.petHandbookReportPending = [
            ...pending,
            {
                pet_id: event.configId,
                pet_guid: event.guid,
                report_reward_times: count + 1,
                reward: { rewards: granted },
            },
        ]
        changed = true
    }
    return changed
}

export function takePetHandbookReports(tables, state, ready = false) {
    // Offline GM and login-recovery rewards remain durable until there is an
    // initialized world. Draining sends notifications, never grants again.
    if (!ready || state.world.client_loaded !== true) return []
    const pending = state.petHandbookReportPending ?? []
    valid(Array.isArray(pending), 'Invalid pending handbook reports')
    if (!pending.length) return []
    // Present the stored grant on delivery, including notifications queued
    // before this projection existed. Never settle it a second time.
    const src = rewardSource(tables, 'petHandbookReportReward')
    state.petHandbookReportPending = []
    return pending.map((entry) => ({
        ...entry,
        reward: {
            ...entry.reward,
            src: entry.reward.src ?? src,
            rewards: displayRewards(tables, entry.reward.rewards),
        },
    }))
}
