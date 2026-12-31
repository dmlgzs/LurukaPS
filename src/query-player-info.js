import { teamV2QueryContexts, projectTeamV2QueryContexts } from './team-v2-eligibility.js'
import { ErrorCode } from './error-codes.js'
import { ownerCard, cardBirthday } from './player-birthday.js'
import { ensure } from './handlers/common.js'
import { publicProfile } from './public-profile.js'

// Current friendAction batches player_ids in groups of100. Selectors are
// requested data areas, never permission to expose another account's wallet.
export const PLAYER_INFO_QUERY_LIMIT = 100
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function basicInfo(basic, id) {
    ensure(object(basic) && basic.id === id, 'Saved profile identity is malformed', ErrorCode.GameConfig)
    ensure(
        basic.deleted === undefined || typeof basic.deleted === 'boolean',
        'Saved profile visibility is malformed',
        ErrorCode.GameConfig,
    )
    return basic
}

export function queryPlayerInfo(c, request, store) {
    const playerIds = request.player_ids ?? [],
        types = request.types ?? [],
        dungeonQueries = request.dungeon_query_list ?? []
    ensure(
        Array.isArray(playerIds) && Array.isArray(types) && Array.isArray(dungeonQueries),
        'Player query arrays are malformed',
    )
    ensure(playerIds.length <= PLAYER_INFO_QUERY_LIMIT, 'Too many queried players', ErrorCode.QueryPlayerTooMuch)
    ensure(
        playerIds.every((id) => uint(id) && id > 0),
        'Invalid queried player identity',
        ErrorCode.InvalidTarget,
    )
    // Current protocol enum PBQT_ALL0 through PBQT_SHOW_CASE17. Preserve the
    // existing self query's complete own basic-info response; peer responses
    // use the existing public whitelist for every recognized selector.
    ensure(
        types.every((type) => Number.isInteger(type) && type >= 0 && type <= 17),
        'Unknown player query selector',
    )
    ensure(uint(request.qtype ?? 0), 'Player query mode is malformed')
    ensure((request.qtype ?? 0) === 0, 'Player query mode is not implemented', ErrorCode.FunctionClosed)
    ensure(uint(c.id) && c.id > 0, 'Query account identity is malformed', ErrorCode.GameConfig)
    const contexts = dungeonQueries.length ? teamV2QueryContexts(c.tables, dungeonQueries) : []
    const ids = [...new Set(playerIds.length ? playerIds : [c.id])],
        playerInfos = []
    const birthdayRequested = !types.length || types.includes(0) || types.includes(14)
    let deactivated = false
    const append = (value, id, state) => {
        const basic = basicInfo(value, id)
        if (id !== c.id && basic.deleted === true) {
            deactivated = true
            return
        }
        const profile = structuredClone(id === c.id ? ownerCard(basic) : publicProfile(basic))
        // Scope disclosure to the card request. Chat and other public
        // snapshots never store a copy of a previously visible birthday.
        if (id !== c.id && birthdayRequested) {
            const birthday = cardBirthday(basic.birthday)
            if (birthday) profile.birthday = birthday
        }
        playerInfos.push(projectTeamV2QueryContexts(c, profile, state, id, contexts))
    }
    if (c.basicsOnly && !contexts.length) store.readBasics(ids, append)
    else
        for (const id of ids) {
            if (id === c.id) append(c.state?.player?.basic_info, id, c.state)
            else if (store.hasPlayer(id)) store.read(id, (state) => append(state?.player?.basic_info, id, state))
        }
    ensure(playerInfos.length > 0 || !deactivated, 'Queried player is deactivated', ErrorCode.TargetPlayerDeactivated)
    return { player_infos: playerInfos }
}
