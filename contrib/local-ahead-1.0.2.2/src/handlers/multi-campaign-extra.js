import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// MultiCampaign requests 9591 PlayerLikeList / 9594 ComboStart.
//
//  · 9591: the client parser MultiTeamParser handles the 9592 SCPlayerLikeList
//    push. Likes are peer-validated against the same multi-campaign dungeon
//    before they enter a bounded ledger. The SC field meaning (submitter versus
//    recipient) is not established by the client data, so the accepted list is
//    echoed only to its sender instead of being fanned out to peers.
//  · 9594: protocol.json defines an empty request body (cs.ProtoNullRsp) and no
//    response, while its pair 9595 ComboStop is server-to-client. The handler
//    therefore treats a client copy as the combo-start marker of the current
//    campaign run. A copy outside a campaign is rejected.
const MAX_LIKES = 16
const MAX_LIKE_LEDGER = 64

export function registerMultiCampaignExtra(on, store) {
    on('MultiCampaignPlayerLikeList', (c, r) => {
        const ids = r.like_player_ids ?? []
        ensure(Array.isArray(ids) && ids.length <= MAX_LIKES, 'Too many liked players')
        ensure(
            ids.every((id) => Number.isInteger(id) && id > 0 && id <= 0xffffffff),
            'Invalid liked player',
            ErrorCode.InvalidTarget,
        )
        ensure(new Set(ids).size === ids.length, 'Duplicate liked player')
        const campaign = c.state.multiCampaign
        ensure(
            campaign && Number.isInteger(campaign.dungeon_id) && campaign.dungeon_id > 0,
            'Not in a multi campaign',
            ErrorCode.NotInMatchTeam,
        )
        const ledger = (campaign.likesGiven ??= [])
        ensure(
            Array.isArray(ledger) &&
                ledger.length <= MAX_LIKE_LEDGER &&
                ledger.every((entry) => Number.isInteger(entry.player_id) && Number.isInteger(entry.at)),
            'Malformed multi campaign like ledger',
            ErrorCode.GameConfig,
        )
        for (const id of ids) {
            ensure(id !== c.id, 'Cannot like yourself')
            ensure(store.hasPlayer(id), 'Liked player does not exist', ErrorCode.InvalidTarget)
            const peer = store.read(id, (state) => state.multiCampaign?.dungeon_id ?? 0)
            ensure(peer === campaign.dungeon_id, 'Liked player is not in this campaign', ErrorCode.InvalidTarget)
            if (!ledger.some((entry) => entry.player_id === id)) {
                ensure(ledger.length < MAX_LIKE_LEDGER, 'Like ledger is full', ErrorCode.GameConfig)
                ledger.push({ player_id: id, at: c.now })
            }
        }
        c.pushBefore('CSProtoMultiCampaignPlayerLikeListSync', {
            player_id: c.id,
            like_player_ids: ids,
            map_type: 0,
            line_id: campaign.line_id ?? 0,
        })
    })
    on('SCProtoMultiCampaignComboStart', (c, r) => {
        ensure(r === undefined || (r && typeof r === 'object' && !Array.isArray(r)), 'Invalid combo start body')
        const campaign = c.state.multiCampaign
        ensure(
            campaign && Number.isInteger(campaign.dungeon_id) && campaign.dungeon_id > 0,
            'Not in a multi campaign',
            ErrorCode.NotInMatchTeam,
        )
        ensure(campaign.comboStartedAt === undefined, 'Combo already started', ErrorCode.InvalidLogic)
        ensure(Number.isInteger(c.now) && c.now >= 0, 'Invalid combo clock', ErrorCode.GameConfig)
        campaign.comboStartedAt = c.now
    })
}
