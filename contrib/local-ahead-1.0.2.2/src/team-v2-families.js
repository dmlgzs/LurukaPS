import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// CampaignType (ProtoEnum.lua, client 1.0.2.2) → TeamV2 family.
//   101 material, 500 weekly, 1 crisis: the shared-run authority is the
//       entrust catalog (team-v2-run-target.js).
//   300 NestCoop, 400/401 KiboDuel Arena PVE/PVP: the client owns these
//       campaign tables, but this server has no shared-run authority for
//       them yet. They are still real lobby families: the target row comes
//       from their own client table, never from the dungeon families.
// `dungeon.dungeonType` uses the same numbers (101/400/401/500/1 rows in the
// current tables), so a wrong-family target cannot silently resolve.
const families = new Map([
    [101, Object.freeze({ kind: 'material', table: 'dungeon_material', menu: 1734, authority: 'entrust' })],
    [500, Object.freeze({ kind: 'weekly', table: 'dungeon_weekly', menu: 1735, authority: 'entrust' })],
    [1, Object.freeze({ kind: 'crisis', table: 'dungeon_crisiscrusade', menu: 1733, authority: 'entrust' })],
    // nestcoop_* is the current NestCoop family (7 tables, 0 rows in 1.0.2.2);
    // system_unlock 2001 is the only nestcoop system entry (deviant lair icon).
    [300, Object.freeze({ kind: 'nest', table: 'nestcoop_level', menu: 2001, authority: 'nest' })],
    // kibo_duel / kibo_duel_pvp carry dungeonId 40000/50000 (dungeonType
    // 400/401). No client-proven TeamV2 menu unlock id exists for the arena,
    // so menu stays null instead of reusing an unrelated pet system id.
    [400, Object.freeze({ kind: 'kibo_pve', table: 'kibo_duel', menu: null, authority: 'kibo' })],
    [401, Object.freeze({ kind: 'kibo_pvp', table: 'kibo_duel_pvp', menu: null, authority: 'kibo' })],
])
export const TEAM_V2_FAMILY_TYPES = Object.freeze([...families.keys()].sort((a, b) => a - b))
const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff

export function teamV2Family(typ) {
    ensure(
        Number.isSafeInteger(typ) && families.has(typ),
        'TeamV2 campaign family is not implemented',
        ErrorCode.FunctionClosed,
    )
    return families.get(typ)
}

// Resolve a wire target (dungeon_system_id) only in its own family table.
// An out-of-family id is a configuration error, never a fallback to another
// campaign's dungeon.
export function teamV2TargetRow(tables, typ, id) {
    const family = teamV2Family(typ)
    ensure(positive(id), 'Malformed TeamV2 target', ErrorCode.ReqParamsError)
    const row = tables.find(family.table, id)
    ensure(
        row && positive(row.dungeonId) && tables.find('dungeon', row.dungeonId),
        'Shared team target configuration unavailable',
        ErrorCode.DungeonConfNotExist,
    )
    return { family, row }
}
