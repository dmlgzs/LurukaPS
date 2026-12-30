import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// KiboDuel competition requests 11863 MatchRankGetReward / 11865 CompetitionStartMatch.
//
// Evidence (client 1.0.2.2): kibo_duel_competition_rank (26), _reward (6) and
// _season (1) carry data, and the client syncs competition seasons through
// 11864, but the server keeps no competition points, rank, season progress or
// matchmaking state. Granting a rank reward or entering a match would have to
// invent that progress. Both handlers validate the request against the real
// tables and then refuse with FunctionClosed.
export function registerKiboCompetition(on) {
    on('MatchRankGetReward', (c, r) => {
        const mode = r.mode ?? 0,
            rewardId = r.reward_id ?? 0
        ensure(Number.isInteger(mode) && mode >= 0, 'Invalid match rank mode')
        ensure(mode === 1, 'Match rank mode is not implemented', ErrorCode.FunctionClosed)
        ensure(Number.isInteger(rewardId) && rewardId > 0, 'Invalid match rank reward')
        ensure(
            c.tables.get('kibo_duel_competition_reward').some((row) => row.ID === rewardId),
            'Unknown match rank reward',
            ErrorCode.KiboDuelConfNotExist,
        )
        ensure(false, 'Competition rank progress is not modeled', ErrorCode.FunctionClosed)
    })
    on('CompetitionStartMatch', (c, r) => {
        ensure(Number.isInteger(r.mode ?? 0) && (r.mode ?? 0) >= 0, 'Invalid competition mode')
        ensure(typeof (r.cancel ?? false) === 'boolean', 'Invalid competition cancel flag')
        ensure(false, 'Competition matchmaking is not modeled', ErrorCode.FunctionClosed)
    })
}
