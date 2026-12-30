import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { publicProfile } from '../public-profile.js'

// 11046 MapViewGetPlayerInfo: batch fetch of map-view player entries.
//
// The client answers through MapViewOtherPlayerInfo {player_id, player_info,
// hero, mount, ...}. Only the public profile whitelist may leave the server
// (public-profile.js); battle/attr data belongs to live scene sessions and is
// not exposed from a saved profile. Presence (status/zone/host) is not stored
// in the save, so those fields are left at their defaults instead of claiming
// a player is online. Unknown ids are skipped exactly like PlayerInfo does.
const MAX_IDS = 100

export function registerMapView(on, store) {
    on('MapViewGetPlayerInfo', (c, r) => {
        const ids = r.player_ids ?? []
        ensure(Array.isArray(ids) && ids.length <= MAX_IDS, 'Too many map view players')
        ensure(
            ids.every((id) => Number.isInteger(id) && id > 0 && id <= 0xffffffff),
            'Invalid map view player id',
            ErrorCode.InvalidTarget,
        )
        const players = []
        for (const id of [...new Set(ids)]) {
            let basic
            if (id === c.id) basic = publicProfile(c.state.player.basic_info)
            else if (store.hasPlayer(id)) basic = store.read(id, (state) => publicProfile(state.player.basic_info))
            if (!basic || basic.deleted === true) continue
            players.push({
                player_id: id,
                player_info: {
                    player_id: id,
                    name: basic.name,
                    face: basic.wardrobe,
                    ...(basic.clothes_info === undefined ? {} : { clothes_info: basic.clothes_info }),
                    ...(basic.skin_id === undefined ? {} : { skin_id: basic.skin_id }),
                },
            })
        }
        return { players }
    })
}
