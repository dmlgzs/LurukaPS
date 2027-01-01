import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

export function registerHomeVisitorQueries(on, tables, store) {
    // EnterHome only admits the owner. Neither friends nor previous visits
    // count as guests currently present in a home.
    on('QueryHomeVisitorCount', (c, r) => {
        const id = r.creator_id
        ensure(id > 0, 'Missing home creator', ErrorCode.InvalidArgument)
        ensure(id === c.id || store.hasPlayer(id), 'Unknown home creator', ErrorCode.NoPlayerWithTheGivenID)
        return { creator_id: id, visitor_count: 0 }
    })
    on('QueryHomeVisitRecord', (c, r) => {
        ensure(r.query_own, 'Visit history is owner-only', ErrorCode.InvalidArgument)
        return { creator_id: c.id, records: c.state.homeVisitRecords ?? [] }
    })
    let homeId
    on('QueryHomeVisitorList', (c, r) => {
        ensure(r.query_own, 'Visitor list is owner-only', ErrorCode.InvalidArgument)
        homeId ??= Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
        ensure(Number.isSafeInteger(homeId) && homeId > 0, 'Missing home map configuration', ErrorCode.GameConfig)
        const creator = {
            pid: c.id,
            name: c.state.player.basic_info.name,
            in_home: c.state.world.map_id === homeId,
            online: true,
            away: false,
        }
        return { creator_id: c.id, creator, visitors: [] }
    })
}
