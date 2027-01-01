import { achievementCatalogue } from './achievements.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { monumentLevels } from './home-monument-levels.js'

// AchievementStore.GetTrophyByGroupQuality counts finished achievements of one
// trophy rank in a small or main group. Claiming their rewards is not needed.
function trophies(tables, state, group, rank) {
    const { byId, groups } = achievementCatalogue(tables),
        parents = new Map(groups.map((row) => [row.id, row.achiGroupId])),
        entries = readDraftField(readDraftField(state, 'achievements'), 'entries') ?? {}
    return Object.entries(entries).filter(([id, entry]) => {
        const row = entry?.finishTime > 0 && byId.get(Number(id))
        return row && row.achiLevel === rank && (row.groupId === group || parents.get(row.groupId) === group)
    }).length
}

export function upgradeMonument(c, { guid }) {
    const { tables, state } = c,
        build = state.home?.builds?.find((row) => row.guid === guid)
    ensure(build, 'Monument instance is not owned', ErrorCode.HomeBuildGuidInvild)
    const levels = monumentLevels(tables)?.get(build.build_id)
    ensure(levels, 'Building is not a monument', ErrorCode.BuildTypeNotMatch)
    ensure(build.status === 1 && build.locate, 'Monument is not placed', ErrorCode.HomeBuildInvalidStatus)
    const current = levels.get(build.build_level || 1),
        next = levels.get((build.build_level || 1) + 1)
    ensure(next, 'Monument has reached its maximum level', ErrorCode.HomeBuildStatusLimit)
    const needs = String(current.need_achievement)
        .split('|')
        .filter(Boolean)
        .map((text) => text.split('#').map(Number))
    ensure(
        needs.length && needs.every((need) => need.length === 2 && need.every((n) => Number.isSafeInteger(n) && n > 0)),
        'Monument requirement is malformed',
        ErrorCode.GameConfig,
    )
    for (const [rank, count] of needs)
        ensure(
            trophies(tables, state, current.achievement_group_ID, rank) >= count,
            'Not enough finished achievements',
            ErrorCode.AchievementCantReward,
        )
    // The client switches the model from the home sync sent before this reply.
    build.build_level = next.lv
    state.homeRevision = (state.homeRevision || 0) + 1
    return { guid, level: next.lv }
}
export function registerHomeMonument(on) {
    on('HomeBuildAchievementUpgrade', upgradeMonument)
}

// 16095#level#count over different monuments, standing or stored.
export const monumentLevelRule = (tables, tokens) =>
    tokens.length === 3 &&
    tokens[2] > 0 &&
    [...(monumentLevels(tables)?.values() ?? [])].filter((levels) => levels.has(tokens[1])).length >= tokens[2]
export function monumentLevelValue(tables, state, [, level]) {
    const home = readDraftBranch(state, 'home'),
        monuments = monumentLevels(tables),
        reached = new Set()
    for (const field of ['builds', 'storedBuilds'])
        for (const build of readDraftField(home, field) ?? [])
            if (monuments.has(build.build_id) && (build.build_level || 1) >= level) reached.add(build.build_id)
    return reached.size
}
