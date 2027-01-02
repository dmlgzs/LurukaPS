import { u64 } from '../combat-state.js'
import { ensure } from './common.js'

// Client presentation / telemetry uploads that the server does not simulate.
//
// Evidence for each group:
//  · 11049 FsmChange / 11071 AnimatorSyncInfo: the native client owns its
//    animation FSM (the server has no client-animation model). Neither entry
//    has a response, and the paired 11050/11072 broadcast entries are client
//    presentation relays, not authoritative state. The server keeps no
//    persisted copy: a reconnect re-sends the current client state anyway.
//  · 11056 AttributeUpdate / 11132 BattleAttrbuteChange: report-only uploads.
//    Authoritative attribute changes arrive through 10705 battle reports
//    (handled in handlers/combat.js); these standalone entries have no rsp
//    and no server consumer.
//  · 11118 DamageDoge: perfect-dodge progress is recorded from 9904
//    ClientBehaviourRecord (special-miss-progress.js). This upload has no
//    event identity and no rsp, so it must not double-count progress.
//  · 11120 WitchTime: the current client emits 9904/13089 for a perfect
//    dodge (special-miss-progress.js). 11120 only needs its empty ACK.
//  · 10900/10904/10911/10912/10913 Ace: anti-cheat pass-through. This server
//    has no ACE backend: it never sends 10902 AceServerTicket or 10915
//    AceDataReq, and these uploads have no response. Accepting (and
//    discarding) them keeps the client's anti-cheat channel from erroring;
//    no verdict, ban or persisted blob is invented here.
function boundedArray(value, label, limit = 256) {
    ensure(value === undefined || (Array.isArray(value) && value.length <= limit), `Too many ${label}`)
    return value ?? []
}
function aceData(value, label) {
    ensure(value === undefined || (typeof value === 'string' && value.length <= 1 << 20), `Invalid ${label}`)
}

export function registerClientSync(on) {
    on('FsmChange', (c, r) => {
        boundedArray(r.paramChanges, 'FSM parameter changes')
        boundedArray(r.stateChanges, 'FSM state changes')
        boundedArray(r.stringMap, 'FSM string map', 64)
        boundedArray(r.changes, 'FSM changes', 64)
    })
    on('AnimatorSyncInfo', (c, r) => {
        boundedArray(r.paramChanges, 'animator parameter changes')
        boundedArray(r.animator_info, 'animator infos', 64)
    })
    on('AttributeUpdate', (c, r) => {
        boundedArray(r.infos, 'attribute updates')
    })
    on('BattleAttrbuteChange', (c, r) => {
        u64(r.uuid)
        boundedArray(r.attrButeInfos, 'battle attribute changes')
    })
    on('DamageDoge', (c, r) => {
        u64(r.attack_uid)
        u64(r.unit_id)
    })
    on('WitchTime', (c, r) => {
        u64(r.uuid)
        return {}
    })
    on('AceUpload', (c, r) => aceData(r.data, 'ACE data'))
    on('AceTicketAck', (c, r) => {
        ensure(Number.isInteger(r.u32) && r.u32 >= 0 && r.u32 <= 0xffffffff, 'Invalid ACE ticket ACK')
    })
    for (const name of ['AceUploadData1', 'AceUploadData2', 'AceUploadData4'])
        on(name, (c, r) => {
            aceData(r.data, 'ACE anti data')
            ensure(r.account_info === undefined || typeof r.account_info === 'object', 'Invalid ACE account info')
        })
    // Explicitly not registered here: 11152/11154/11156 element link nodes and
    // 11160/11162 bullet link-node delete/update are visual chain relays. The
    // bullet add path (11158) already has a validated relay in
    // bullet-link-visual-sync.js; the remaining pairs have no server-side
    // link-node model yet and are tracked as remaining coverage, not no-ops.
}
