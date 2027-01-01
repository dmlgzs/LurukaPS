import { acceptMassKiboPositions } from '../mass-kibo.js'
import {
    createClientMonster,
    createClientWorldItem,
    createWorldObjectAoi,
    deleteWorldObjectAoi,
    queryWorldObjectStates,
} from '../world-object-aoi.js'
import { publishRemoteMap } from '../world-daily-collections.js'
import { worldGridQuery } from '../world-object-grids.js'

export function registerWorldObjectAoi(on, tables, playableRoster) {
    on('ClientCreateMonster', (c, r) => createClientMonster(c, r, playableRoster), { kernel: 'scene' })
    on('ClientQueryGridObjs', worldGridQuery(tables))
    on('ClientQueryObjInfo', (c, request) => queryWorldObjectStates(tables, c.state, request.obj_id ?? []))
    on('TryCreateWorldObj', createWorldObjectAoi, { kernel: 'scene' })
    on('ClientCreateWorldItem', createClientWorldItem, { kernel: 'scene' })
    on('TryDeleteWorldObj', deleteWorldObjectAoi, { kernel: 'scene' })
    on('ClientDeleteAgent', (c, r) => deleteWorldObjectAoi(c, { u64s: r.uids }), { kernel: 'scene' })
    on('MassKiboUsedPosRes', acceptMassKiboPositions, { kernel: 'scene' })
    // SC-prefixed in the current dictionary, but its actual Native sender is
    // C2S9199.9200 fills the remote cache and releases pending callbacks.
    on('SCProtoDynamicObjInfosReq', (c, request) => {
        publishRemoteMap(c, request.u32)
        return {}
    })
}
