import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { optionalRows } from './table-optional.js'

// World requests 9114 SetLevel / 9140 CheckAreaBuff / 10852 Voting.
//
// Evidence (client 1.0.2.2):
//  · 9114 answers through 9115 SCLevelSync {cur_level, free_set, set_time}, but
//    no shipped table carries an activity-level definition: world_area_level_collect
//    only names collection areas (no level column) and is referenced by
//    world_area.areaLevelCollectId, not by a level selector. The level value
//    cannot be validated, so the handler refuses rather than storing an
//    unverifiable number.
//  · 9140 carries a world object/buff id plus an enter/leave flag. world_buff
//    has 488 rows, so the id is validated against it and membership is kept in
//    the player state; no buff packet is invented because the exact obj_id to
//    buff mapping is not established.
//  · 10852 votes on a world voting id with a WorldVotingVal (0..3). No voting
//    table exists in the export manifest, so the id has no configuration and
//    the handler refuses.
const MAX_AREA_BUFFS = 32

function uint(value, label) {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, `Invalid ${label}`)
    return value
}

export function registerWorldExtra(on) {
    on('WorldMapSetLevel', (c, r) => {
        const level = uint(r.u32, 'world activity level')
        ensure(level > 0, 'Invalid world activity level')
        ensure(false, 'World activity level configuration is not shipped', ErrorCode.GameConfig)
    })
    on('WorldCheckAreaBuff', (c, r) => {
        const id = uint(r.obj_id, 'area buff id')
        ensure(id > 0, 'Invalid area buff id')
        ensure(typeof r.bIn === 'boolean', 'Invalid area buff flag')
        ensure(c.tables.find('world_buff', id), 'Unknown world buff', ErrorCode.InvalidArgument)
        const list = c.state.world.areaBuffs ?? []
        ensure(
            Array.isArray(list) && list.length <= MAX_AREA_BUFFS,
            'Area buff ledger is malformed',
            ErrorCode.GameConfig,
        )
        ensure(
            list.every((entry) => Number.isInteger(entry.id) && entry.id > 0 && Number.isInteger(entry.at)),
            'Area buff ledger is malformed',
            ErrorCode.GameConfig,
        )
        if (r.bIn) {
            ensure(!list.some((entry) => entry.id === id), 'Area buff already active', ErrorCode.InvalidArgument)
            c.state.world.areaBuffs = [...list, { id, at: c.now }]
        } else {
            ensure(
                list.some((entry) => entry.id === id),
                'Area buff is not active',
                ErrorCode.InvalidArgument,
            )
            c.state.world.areaBuffs = list.filter((entry) => entry.id !== id)
        }
    })
    on('WorldVotingReq', (c, r) => {
        const id = uint(r.id, 'world voting id')
        ensure(id > 0, 'Invalid world voting id')
        ensure(
            r.val === undefined || (Number.isInteger(r.val) && r.val >= 0 && r.val <= 3),
            'Invalid world voting value',
        )
        ensure(false, 'World voting configuration is not shipped', ErrorCode.GameConfig)
    })
}
