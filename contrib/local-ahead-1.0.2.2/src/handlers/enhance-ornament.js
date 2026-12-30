import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// 6033 EnhanceOrnament {guid, op} -> SCEnhanceOrnament {suc}.
//
// Client evidence for 1.0.2.2: AccessoryManager.req_enhanceAccessory(accessoryId, op)
// fills guid/op unchanged and sends 6033 (dump.cs; verified in the disassembly:
// SetGuid(accessoryId), SetOp(op), SendMessage(0x1791)). The client UI text says
// 装备同调 consumes materials to raise the ornament score and strengthen every
// attribute entry (lang_map_all 39526584026880: "同调会使装备评分提升，同时所有属性
// 词条都得到强化"; 39526584025600 "装备同调"; 43160126357760 "同调参数错误").
// However no exported 1.0.2.2 table, column or enum defines the op encoding, the
// material list, the cost, the score cap or the attribute formula - the selector is
// computed in client UI code that is not part of the exported authority. A wrong
// guess could consume real materials or destroy/duplicate an ornament.
//
// This server already registers the separate UpgradeOrnament (6021), OrnamentGradeUp
// (6034), OrnamentInherit (6035) and SmeltOrnament (10205) operations that cover the
// documented per-feature flows. This handler therefore proves the ornament is owned
// and rejects an unresolved op with the client's own EnhanceOrnamentParam error
// instead of mutating anything or reporting a fake success.
const uint32 = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff

export function registerEnhanceOrnament(on) {
    on('EnhanceOrnament', (c, r) => {
        const guid = r.guid ?? 0
        ensure(uint32(guid) && guid > 0, 'Invalid ornament guid', ErrorCode.EnhanceOrnamentParam)
        const entry = (c.state.ornaments ?? []).find((row) => row.guid === guid)
        ensure(entry, 'Ornament does not exist', ErrorCode.OrnamentNotExist)
        ensure(uint32(r.op), 'Invalid ornament enhance op', ErrorCode.EnhanceOrnamentParam)
        ensure(false, 'Combined ornament enhance op is not defined by the client data', ErrorCode.EnhanceOrnamentParam)
    })
}
