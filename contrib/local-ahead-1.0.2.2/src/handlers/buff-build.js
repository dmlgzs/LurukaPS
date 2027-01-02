import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { aggregateCosts, spend } from '../inventory.js'
import { parseRewards } from '../rewards.js'

// 6180 CreatBuffBuild: create a wild buff building by table id.
//
// home_building_buff_world (3 rows: 1001/2001/3001) defines the level, group,
// material cost and buff id. The server keeps no wild buff-building ledger, so
// this handler owns one: it validates the id, rejects a duplicate, charges the
// configured material through the ordinary inventory spend path (the dispatch
// then publishes the bag delta), and records the placed building. The buff
// itself is not applied: buffId 2011 is not a world_buff row, so the effect
// pipeline for these buildings is not established by the client data.
const MAX_BUFF_BUILDS = 32

export function registerBuffBuild(on) {
    on('CreatBuffBuild', (c, r) => {
        const id = r.u32 ?? 0
        ensure(Number.isInteger(id) && id > 0, 'Invalid buff building id')
        const row = c.tables.find('home_building_buff_world', id)
        ensure(row, 'Unknown buff building', ErrorCode.BuffBuildConfnotFind)
        ensure(
            Number.isInteger(row.level ?? 1) && (row.level ?? 1) >= 1,
            'Invalid buff building level',
            ErrorCode.GameConfig,
        )
        const list = c.state.world.buffBuilds ?? []
        ensure(
            Array.isArray(list) && list.length <= MAX_BUFF_BUILDS,
            'Buff building ledger is malformed',
            ErrorCode.GameConfig,
        )
        ensure(!list.some((entry) => entry.id === id), 'Buff building already exists', ErrorCode.BuffBuildExist)
        ensure(list.length < MAX_BUFF_BUILDS, 'Too many buff buildings', ErrorCode.GameConfig)
        const costs = parseRewards(row.material)
        ensure(
            costs.length > 0 && costs.every((cost) => (cost.itemtype ?? 3) === 3),
            'Buff building material type is not implemented',
            ErrorCode.FunctionClosed,
        )
        spend(
            c.state,
            aggregateCosts(costs.map((cost) => ({ item_id: cost.itemid, item_num: cost.itemnum }))),
            0,
            c.now,
        )
        c.state.world.buffBuilds = [...list, { id, level: row.level ?? 1, created_at: c.now }]
    })
}
