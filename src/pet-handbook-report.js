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
    // Build each species' task history once. Keep settlement in acquisition
    // order so duplicates, caps and the reported instance GUID stay paired.
    const bySpecies = new Map()
    for (const event of events) {
        const identity = parsePetGuid(event.guid)
        valid(
            identity.type === 2 && identity.ownerId === state.player.basic_info.id,
            'Invalid acquired handbook pet identity',
        )
        if (bySpecies.has(event.configId)) continue
        const row = tables.find('pet', event.configId)
        ensure(row, 'Acquired handbook pet configuration is missing', ErrorCode.PetConfNotExist)
        if (row.iconographyshow !== 1 || !row.iconographyTaskId) continue
        const cap = row.iconographyreporttimes
        valid(uint(cap), 'Invalid pet handbook report limit')
        if (!cap) {
            bySpecies.set(event.configId, [])
            continue
        }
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
        bySpecies.set(event.configId, rewards)
    }
    if (!bySpecies.size) return false
    const only = new Set(bySpecies.keys())
    preparePetHandbook(tables, state, { only })
    let pending
    for (const { configId, guid, source } of events) {
        const rewards = bySpecies.get(configId)
        if (!rewards) continue
        const previous = state.petHandbook?.[configId],
            count = previous?.report_reward_times ?? 0
        valid(previous && uint(count), 'Invalid saved pet handbook report count')
        const obtained = recordHandbookObtain(previous, source)
        state.petHandbook[configId] = obtained
        // Report eligibility is independent of the actual acquisition count.
        if (!rewards.length) continue
        valid(count <= rewards.length, 'Invalid saved pet handbook report count')
        if (count === rewards.length) continue
        if (!pending) {
            const old = state.petHandbookReportPending ?? []
            valid(Array.isArray(old), 'Invalid pending handbook reports')
            pending = old.slice()
        }
        const granted = grantRewards(tables, state, [rewards[count]])
        obtained.report_reward_times = count + 1
        pending.push({ pet_id: configId, pet_guid: guid, report_reward_times: count + 1, reward: { rewards: granted } })
    }
    if (pending) state.petHandbookReportPending = pending
    markHandbookDirty(state, ...only)
    return true
}

// The capture UI sees the acquisition before the report and its paid
// counter afterwards. Only split the matching live grant, never a queued
// delivery, replay, unrelated species or an acquisition past the cap.
export function captureHandbookUpdates(caught, handbook, reports) {
    if (!handbook || !reports.length) return
    const { guid, petId, previousReports } = caught
    const row = handbook.infos.find((entry) => entry.pet_id === petId)
    if (
        row?.report_reward_times !== previousReports + 1 ||
        !reports.some(
            (entry) =>
                entry.pet_guid === guid &&
                entry.pet_id === petId &&
                entry.report_reward_times === row.report_reward_times,
        )
    )
        return
    return {
        acquired: {
            infos: handbook.infos.map((item) =>
                item === row ? { ...item, report_reward_times: previousReports } : item,
            ),
        },
        paid: { infos: [row] },
    }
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
