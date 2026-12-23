import {
    createWorldObjectAoi,
    deleteWorldObjectAoi,
    dynamicWorldObjectSnapshot,
    queryWorldObjectStates,
} from '../world-object-aoi.js'
import { worldBossDailySnapshot } from '../world-boss-daily.js'

export function registerWorldObjectAoi(on, tables) {
    on('ClientQueryObjInfo', (c, request) => queryWorldObjectStates(tables, c.state, request.obj_id ?? []))
    on('TryCreateWorldObj', createWorldObjectAoi, { kernel: 'scene' })
    on('TryDeleteWorldObj', deleteWorldObjectAoi, { kernel: 'scene' })
    // SC-prefixed in the current dictionary, but its actual Native sender is
    // C2S9199.9200 fills the remote cache and releases pending callbacks.
    on('SCProtoDynamicObjInfosReq', (c, request) => {
        c.push('SCProtoDynamicObjInfosSync', {
            ...dynamicWorldObjectSnapshot(tables, c.state, request.u32),
            extra: { boss_refresh_infos: worldBossDailySnapshot(tables, c.state, request.u32, c.now) },
        })
        return {}
    })
}
