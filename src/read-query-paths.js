import { isDeepStrictEqual } from 'node:util'
import { RequestProjections } from './request-projections.js'
import { syncWorldMapUnlocks } from './world-map-unlocks.js'
import { invokeResourceHandler } from './currency-spending-context.js'
import { novicePackObservationDue } from './novice-pack.js'
import { dailyQueryDue, needsMapEggs } from './world-daily-collections.js'
import { medicineDue } from './medicine.js'

// Audited handler/helper reads, not a name-based classification. Keep writers
// such as GachaData (initialization/inheritance), GetTrialGroup and technology
// queries on their existing transaction path.
export const readOnlyQueryNames = new Set([
    'CSProtoPlayerInfo',
    'CSProtoQueryHomeVisitorCount',
    'CSProtoQueryHomeVisitRecord',
    'CSProtoQueryHomeVisitorList',
    'CSProtoCharDataGetAll',
    'CSProtoFriendRecommend',
    'CSProtoPlayableGetSaveData',
    'CSProtoMultiCampaignDetailedStats',
    'CSProtoGetMaxArealine',
    'CSProtoChatGetIsolateList',
    'CSProtoAbyssData',
    'CSProtoClientQueryObjInfo',
    'CSProtoClientQueryGridObjs',
    'SCProtoDynamicObjInfosReq',
    'CSProtoShopInfoReq',
    'CSProtoListShopArrayItems',
    'CSProtoPlayerMallGetRechargeDiamond',
    'CSProtoGachaHistory',
])
export const mailboxQueryNames = new Set(['CSProtoGetMailboxSummary', 'CSProtoListMails', 'CSProtoSyncMailbox'])
// A list may be the first activity after reset. Keep 18040 and the login-day
// write together, just as red-dot edits and receipt consumption stay durable.
export const conditionalMallQueries = new Map([
    ['CSProtoPlayerMallGetPayGoodsList', novicePackObservationDue],
    ['CSProtoPlayerMallBatchGetPayGoodsList', novicePackObservationDue],
    ['CSProtoPlayerMallGetDiamondGoodsList', novicePackObservationDue],
    ['CSProtoPlayerMallBatchGetDiamondGoodsList', novicePackObservationDue],
    [
        'CSProtoMallReddotSet',
        (_tables, _state, _now, request) => !!(request.diamond_reddot?.length || request.pay_reddot?.length),
    ],
    [
        'CSProtoGetRechargePopupData',
        (_tables, state) => !!state.mall?.popupQueue?.length || state.mall?.pendingPopup != null,
    ],
])

function mailboxDraft(base) {
    const root = base.mailboxV1
    // Initialization, malformed ledgers and calendar changes retain the full
    // observer/transaction path. These readers only write root fields/history.
    if (!root || root.schema !== 1 || root.initialized !== true || !Array.isArray(root.history)) return null
    const history = Object.isFrozen(root.history) ? root.history : root.history.slice()
    return { mail: base.mail, mailboxV1: { ...root, history } }
}

export function tryReadQuery(game, session, entry, request, { now, reply, pushSeq }) {
    const mailbox = mailboxQueryNames.has(entry.name)
    const needsMallTransaction = conditionalMallQueries.get(entry.name)
    const skillFailure = entry.name === 'CSProtoSkillFailVec'
    if (!mailbox && !needsMallTransaction && !skillFailure && !readOnlyQueryNames.has(entry.name)) return null
    const historySource = entry.name === 'CSProtoGachaHistory' && game.store.historySource?.(session.id)
    const basicsOnly =
        entry.name === 'CSProtoPlayerInfo' && game.store.layoutVersion === 5 && !request.dungeon_query_list?.length
    const projection = mailbox && game.store.mailboxSource?.(session.id, entry.name === 'CSProtoSyncMailbox')
    const invoke = (base) => {
        if (needsMallTransaction?.(game.tables, base, now, request)) return null
        // 9199 remains read-only between generations. First access and
        // rollover publish the exact rows committed by the normal transaction.
        if (entry.name === 'SCProtoDynamicObjInfosReq' && needsMapEggs(game.tables, base, request.u32, now)) return null
        // 11150 normally shares the combat transaction's medicine maintenance.
        // Never skip pending delivery, cleanup or expiry notifications.
        if (
            skillFailure &&
            base.medicine !== undefined &&
            (medicineDue(base, now) ||
                Object.keys(base.medicine.tracked).length ||
                Object.keys(base.medicine.cleanup).length)
        )
            return null
        // The client caches 9170 answers. If it wins the race with the daily
        // tick, run the normal reset transaction before answering this batch.
        if (entry.name === 'CSProtoClientQueryObjInfo' && dailyQueryDue(game.tables, base, now, request.obj_id))
            return null
        const state = mailbox ? mailboxDraft(base) : base
        if (!state && !historySource && !basicsOnly) return null
        const before = [],
            after = [],
            response = invokeResourceHandler(
                game.handlers.get(entry.id),
                {
                    id: session.id,
                    ...(skillFailure ? { readSkillFailure: true, activityCatalog: game.activities } : {}),
                    state,
                    historySource,
                    projectedMailbox: !!projection,
                    basicsOnly,
                    tables: game.tables,
                    now,
                    sharedTeamRuns: game.teamV2.runs,
                    pushBefore: (name, value) => before.push(game.packet(name, value)),
                    push: (name, value) => after.push(game.packet(name, value, { pushSeq })),
                },
                request,
            )
        if (skillFailure && response === null) return null
        // Do not publish speculative changes or consume their notifications.
        // Expiry/visibility/receipt changes rerun inside the original durable
        // transaction, including achievement observation and codec rollback.
        if (mailbox && !isDeepStrictEqual(state.mailboxV1, base.mailboxV1)) return null
        const packets = [...before, ...(entry.rsp ? [reply(response || {})] : []), ...after]
        if (entry.name === 'CSProtoClientQueryGridObjs' && !session.worldGridActive) {
            const plan = new RequestProjections(game, session, now, false)
            syncWorldMapUnlocks(
                game.tables,
                state,
                undefined,
                (key, value) => plan.set(key, value),
                (name, value) => packets.push(game.packet(name, value)),
            )
            return plan.finish(packets)
        }
        return packets
    }
    if (projection) return invoke(projection)
    return historySource || basicsOnly ? invoke() : game.store.read(session.id, invoke, { cacheKey: session })
}
