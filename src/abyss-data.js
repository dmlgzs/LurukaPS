import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { activeAbyssRotation } from './abyss-rotation.js'
import { lastAbyssChallengeMode } from './abyss-last-mode.js'
import { rotationCarry } from './abyss-rotation-carry.js'
import { rotationTeam } from './abyss-roster.js'
const fields = ['newer', 'persistent', 'rotation']
const ids = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
// The level detail page derives each checkmark from tag status, independently
// of the numeric star count. A perfect clear proves all objectives, but
// carries no evidence about elapsed time or individual actors.
function levelTargets(config, old) {
    const tags = old?.task_tags_list ?? []
    if (tags.length || !old?.passed || !config.star || old.star_num !== config.star) return structuredClone(tags)
    const goals = String(config.challenge ?? '').split('|')
    if (goals.length !== config.star || goals.some((goal) => !goal)) return []
    return goals.map((_, tag_type) => ({ tag_type, status: 2 }))
}
// 11456 sends one previously admitted level. Keep validation and wire fields
// identical to 11450 without projecting unrelated modes and reward ledgers.
export function abyssLevelInfo(tables, mode, id, old, team) {
    const config = tables.find('abbys_level', id)
    ensure(config?.mode === mode, 'Abyss level configuration unavailable', ErrorCode.AbyssInvalidLevel)
    const star = old?.star_num ?? 0
    ensure(
        Number.isInteger(star) && star >= 0 && star <= config.star,
        'Invalid saved abyss star count',
        ErrorCode.GameConfig,
    )
    // The rotation UI uses inherited to choose a formation source.
    // Empty room records are not victories or resumable checkpoints.
    const preset = mode === 3 && !old?.challenge_list?.length && (!old?.passed || old.inherited === true)
    const rooms = preset ? ids(config.dungeonId) : []
    if (preset)
        ensure(
            rooms.length === config.team && rooms.every((room) => Number.isSafeInteger(room) && room > 0),
            'Invalid abyss rotation room list',
            ErrorCode.GameConfig,
        )
    return {
        cur_level: id,
        ...(mode === 3 ? { inherited: preset || old?.inherited === true } : {}),
        challenge_list: preset
            ? rooms.map((dungeon_id, i) => ({ heros: [], ...team?.[i], dungeon_id, win: false }))
            : structuredClone(old?.challenge_list ?? []),
        pass_level_reward_flag: old?.pass_level_reward_flag === true,
        star_num: star,
        passed: old?.passed === true,
        task_tags_list: levelTargets(config, old),
    }
}

export function abyssDataSnapshot(tables, state, now, policy, carry) {
    const result = {}
    const rotation = activeAbyssRotation(tables, now, policy)
    const root = state.abyss ?? {}
    const data = carry ?? rotationCarry(tables, root, rotation) ?? root
    const current = rotation && data.rotation?.id === rotation.id
    const team = current ? rotationTeam(state, data.lastRotationHeroes) : []
    for (let mode = 1; mode <= 3; mode++) {
        const row = tables.find('abbys_mode', mode)
        ensure(row, 'Abyss mode configuration unavailable', ErrorCode.AbyssInvalidMode)
        const active = mode !== 3 || !!rotation
        const levelIds = active ? ids(mode === 3 ? rotation.level : row.level) : []
        ensure(
            new Set(levelIds).size === levelIds.length && levelIds.every((id) => Number.isSafeInteger(id) && id > 0),
            'Invalid abyss level list',
            ErrorCode.GameConfig,
        )
        const saved = mode === 3 ? (current ? data.rotation : {}) : (root.modes?.[mode] ?? {})
        result[fields[mode - 1] + '_mode_info'] = levelIds.map((id) =>
            abyssLevelInfo(tables, mode, id, saved.levels?.[id], team),
        )
        const group = mode === 3 ? rotation?.reward : row.reward
        const rewards = active
            ? tables
                  .get('abbys_reward')
                  .filter((r) => r.groupId === group)
                  .sort((a, b) => a.num - b.num)
            : []
        ensure(
            !active || rewards.length > 0,
            'Abyss star reward configuration unavailable',
            ErrorCode.AbyssStarRewardInvalidGroup,
        )
        const claimed = new Set(saved.starClaims ?? [])
        ensure(
            claimed.size === (saved.starClaims?.length ?? 0) &&
                [...claimed].every((n) => rewards.some((r) => r.num === n)) &&
                rewards.slice(0, claimed.size).every((r) => claimed.has(r.num)),
            'Invalid saved abyss star reward receipts',
            ErrorCode.GameConfig,
        )
        result[fields[mode - 1] + '_star_reward_info'] = {
            // Native GetStarRewardData derives this-claim popup data from the
            // newly appended suffix of this cumulative list. Unclaimed tiers
            // come from abbys_reward and must not pre-fill that client cache.
            reward_list: rewards
                .filter((r) => claimed.has(r.num))
                .map((r) => ({ stage_num: r.num, reward_flag: true })),
        }
    }
    return {
        ...result,
        rotation_id: rotation?.id ?? 0,
        rotation_mode_end_time: rotation?.effectiveEnd ?? 0,
        max_rotation_3star_count: data.maxRotation3starCount ?? 0,
        inherit_notify_flag: !!current && data.inheritNotify === true,
        last_rotation_heros: team,
        rotation_remind_mail_sent_rotation_id: root.rotationRemindMailSentRotationId ?? 0,
        last_challenge_mode: lastAbyssChallengeMode(state),
    }
}

// JudgeOpenBuffDetail (0601457c) takes the LAST cached level's name before
// 11454 clears the flag. Keep all IDs for 11456 and canonical order internally.
export function abyssWireData(data) {
    if (!data.inherit_notify_flag) return data
    const rows = data.rotation_mode_info
    const last = rows.findLast((row) => row.inherited && row.passed)
    if (!last || rows.at(-1) === last) return data
    return { ...data, rotation_mode_info: [...rows.filter((row) => row !== last), last] }
}
