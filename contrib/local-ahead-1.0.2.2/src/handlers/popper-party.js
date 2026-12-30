import { ErrorCode } from '../error-codes.js'
import { ensure, hero } from './common.js'
import { u64 } from '../combat-state.js'

// PopperParty minigame requests 11528 TransferBomp / 11532 ChangeHero / 11541 TakeCard.
//
// Evidence (client 1.0.2.2): the client ships the PopperParty UI and the full
// PopperParty* error family, but no popper table exists in the export manifest
// and the server keeps no PopperParty campaign, player or card state. The
// requests therefore cannot be validated against real party data, and a silent
// success would desynchronise the minigame. Each handler validates the fields
// it received and then rejects with the client's own PopperParty error code.
function uint(value, label) {
    ensure(
        Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff,
        `Invalid ${label}`,
        ErrorCode.PopperPartyBadParam,
    )
    return value
}
function campaignUnavailable() {
    ensure(false, 'PopperParty campaign state is not modeled by the server', ErrorCode.PopperPartySystemError)
}

export function registerPopperParty(on) {
    on('PopperPartyTransferBomp', (c, r) => {
        const target = uint(r.player_id, 'bomb transfer target')
        ensure(target > 0 && target !== c.id, 'Invalid bomb transfer target', ErrorCode.PopperPartyBadParam)
        campaignUnavailable()
    })
    on('PopperPartyChangeHero', (c, r) => {
        const id = u64(r.hero_id)
        ensure(id !== '0', 'Invalid PopperParty hero', ErrorCode.PopperPartyBadParam)
        hero(c.state, id)
        campaignUnavailable()
    })
    on('PopperPartyTakeCard', (c, r) => {
        const config = uint(r.config_id, 'PopperParty card')
        ensure(config > 0, 'Invalid PopperParty card', ErrorCode.PopperPartyBadParam)
        // No popper card table is shipped, so a config id cannot be resolved.
        ensure(false, 'PopperParty card configuration unavailable', ErrorCode.PopperPartySystemError)
    })
}
