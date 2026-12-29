import { archiveGrowupData, syncCultHistoryOnReset } from '../growup-archive.js'
import { ensure } from './common.js'
import { preparePermanent } from '../growup-permanent.js'
import { upgradePermanent } from '../growup-permanent-upgrade.js'
import { pushPermanent } from '../growup-permanent.js'
import { ErrorCode } from '../error-codes.js'
import { boundedSet } from '../combat-state.js'
import { buyGrowupShop } from '../growup-shop.js'
import { armCultPresentation } from '../cult-presentation-entry.js'
export function registerGrowup(on, catalog) {
    on('ActivityGrowUpShopBuyReq', (c, r) => buyGrowupShop(c, catalog, r))
    on('ActivityGrowUpExcultivationReq', (c, r) => upgradePermanent(c, r, catalog))
    on('ArchiveGrowupData', (c, r) => archiveGrowupData(c, r, catalog))
    const system = catalog.growup
    const context = (c, r) => {
        const { row, entry } = catalog.require(c.state, c.now, r.activity_id, [60])
        ensure(
            !row.guideTaskId || catalog.taskDone(c.state, row.guideTaskId),
            'Complete cultivation guide task first',
            ErrorCode.ActivityGrowUpCondLimit,
        )
        return { row, entry, g: entry.growup }
    }
    on('ActivityGrowUpTouchHeadReq', (c, r) => {
        const { row, g } = context(c, r)
        ensure(
            g.cur_starting_id > 0 &&
                g.cur_stage >= 1 &&
                g.cur_stage <= 3 &&
                c.state.world.map_id === system.config(row.systemId).sceneID,
            'Cultivation head-pat interaction has no active scene',
            ErrorCode.ActivityGrowUpInvalidStage,
        )
        if (g.is_touch_head !== 1) {
            ensure(
                !g.cur_event_data?.event_id && !g.rest_interact_pending_id && g.cur_growup_trail_stage !== g.cur_stage,
                'Finish the current cultivation interaction first',
                ErrorCode.ActivityGrowUpInvalidStage,
            )
            // Current ModuleHeadPat0601d39e waits for the null response before
            // closing. RuntimeData06005860 reads exactly1 as already touched.
            // No head-pat reward/refresh formula was found in the current tables.
            g.is_touch_head = 1
        }
        catalog.notifyOne(c, row)
        return {}
    })
    on('ActivityGrowUpEnterReq', (c, r) => {
        // NewScenario/ContinueScenario send 10437 after selecting or restoring
        // a run, before their separate scene-transfer / travel-info requests.
        const { row, entry, g } = context(c, r)
        ensure(g.cur_starting_id > 0, 'Cultivation run has not started', ErrorCode.ActivityGrowUpInvalidStage)
        system.prepare(entry, row.systemId, c.randomInt)
        armCultPresentation(c, row, entry, g)
        pushPermanent(c, catalog)
        catalog.syncGrowupHistory(c, true)
        catalog.notifyGrowupTurn(c, row, g, { refreshRun: true })
        return {}
    })
    on('ActivityGrowUpStartSelectReq', (c, r) => {
        const { entry, row } = context(c, r)
        preparePermanent(system, entry, row.systemId, c.id, c.now)
        const g = system.start(entry, row.systemId, r, c.id, c.randomInt)
        catalog.notifyGrowupTurn(c, row, g, { refreshRun: true })
        return {}
    })
    on('ActivityGrowUpTrainReq', (c, r) => {
        const { entry, row } = context(c, r),
            before = entry.growup.day_start_snapshot
        const result = system.train(entry, row.systemId, r.train_option_id, c.randomInt)
        result.daySnapshot = before
        // The snapshot precedes the action reply. Training and event deltas follow it.
        c.push('CSProtoActivityGrowUpAttrChangeSync', {
            activity_id: row.id,
            change_type: 1,
            growup_attr_change: result.changes,
        })
        catalog.notifyGrowupTurn(c, row, entry.growup, result)
        return { activity_id: row.id, train_option_id: r.train_option_id, train_prob_result: result.result }
    })
    on('ActivityGrowUpRestReq', (c, r) => {
        const { entry, row, g } = context(c, r)
        if (g.rest_interact_pending_id) return { activity_id: row.id, rest_id: g.rest_interact_pending_id }
        const before = g.day_start_snapshot
        const result = system.rest(entry, row.systemId, c.randomInt)
        result.daySnapshot = before
        catalog.notifyGrowupTurn(c, row, g, result)
        return { activity_id: row.id, rest_id: result.row.rest }
    })
    on('ActivityGrowUpRestInteractSubmitReq', (c, r) => {
        const { entry, row, g } = context(c, r)
        ensure(
            g.rest_interact_pending_id > 0 && r.rest_id === g.rest_interact_pending_id,
            'Cultivation rest interaction is not pending',
        )
        const moods = system.tables
            .get('game_events_cul_mood')
            .filter((x) => x.systemId === row.systemId)
            .map((x) => x.moodLevel)
        ensure(
            moods.length > 0 && moods.every((value) => Number.isSafeInteger(value) && value >= 0),
            'Cultivation mood configuration is unavailable',
            ErrorCode.GameConfig,
        )
        // Current NetRequester06005947 maps one bool outcome to0/1, not to an
        // arbitrary difference between configured mood levels. Omitted proto2
        // uint32 has the same zero default as the native getter.
        const moodDelta = r.add_mood_val ?? 0
        ensure(moodDelta === 0 || moodDelta === 1, 'Invalid cultivation rest outcome', ErrorCode.InvalidArgument)
        // TODO: raw strokes are not on this wire; outcome authenticity is not
        // recovered merely by validating its current boolean representation.
        const before = g.day_start_snapshot
        system.completeRestReward(entry, row.systemId, r.rest_id, c.randomInt)
        g.growup_mood.mood_level = Math.min(Math.max(...moods), g.growup_mood.mood_level + moodDelta)
        g.rest_interact_pending_id = 0
        const dayChanged = system.advance(g, row.systemId)
        system.afterAction(entry, row.systemId, dayChanged, c.randomInt)
        catalog.notifyGrowupTurn(c, row, g, { dayChanged, daySnapshot: before })
        return { activity_id: row.id, rest_id: r.rest_id }
    })
    on('ActivityGrowUpResetReq', (c, r) => {
        const { entry, row, g } = context(c, r),
            fresh = system.fresh(row.systemId)
        for (const key of ['final_wins', 'end_data', 'outside_datas', 'outside_score', 'cond_accum_data'])
            fresh[key] = g[key]
        syncCultHistoryOnReset(c, catalog, row, entry, g)
        entry.growup = fresh
        entry.growupRuntime = {}
        delete entry.growupFinance
        delete entry.growupShop
        catalog.notifyGrowupTurn(c, row, fresh, { refreshRun: true })
        return {}
    })
    on('ActivityGrowUpEventSelectReq', (c, r) => {
        const { entry, row, g } = context(c, r)
        const saved = c.requestKey && entry.growupRuntime?.eventReplies?.[c.requestKey]
        if (saved) {
            ensure(
                saved.event === r.event_id && saved.option === (r.optional_id ?? 0),
                'Cultivation event request identity changed',
                ErrorCode.InvalidArgument,
            )
            if (r.optional_id) catalog.notifyGrowupTurn(c, row, g)
            else catalog.notifyOne(c, row, false, { skipEconomy: true })
            return structuredClone(saved.reply)
        }
        // Only a selected option can grant effects. Travel appends assistants
        // or changes their bond, without reassigning the day's training slots.
        const attrs = r.optional_id && new Map(g.growup_train_attr.map((x) => [x.attr_id, x.attr_value]))
        const bonds = r.optional_id && g.assist_chars.map((x) => x.bond)
        const reply = system.selectEvent(entry, row.systemId, r, c.randomInt)
        if (!r.optional_id) catalog.notifyOne(c, row, false, { skipEconomy: true })
        else {
            const changes = g.growup_train_attr
                .map((x) => ({ attr_id: x.attr_id, attr_value: x.attr_value - attrs.get(x.attr_id) }))
                .filter((x) => x.attr_value !== 0)
            if (changes.length)
                c.push('CSProtoActivityGrowUpAttrChangeSync', {
                    activity_id: row.id,
                    change_type: 2,
                    growup_attr_change: changes,
                })
            if (g.assist_chars.length !== bonds.length || g.assist_chars.some((x, i) => x.bond !== bonds[i]))
                catalog.notifyGrowupTurn(c, row, g)
            else catalog.notifyOne(c, row)
        }
        if (c.requestKey) {
            entry.growupRuntime ??= {}
            entry.growupRuntime.eventReplies = { ...entry.growupRuntime.eventReplies }
            boundedSet(
                entry.growupRuntime.eventReplies,
                c.requestKey,
                { event: r.event_id, option: r.optional_id ?? 0, reply: structuredClone(reply) },
                64,
            )
        }
        return reply
    })
    on('ActivityGrowUpEventInfoReq', (c, r) => {
        const { row, g } = context(c, r)
        return system.eventInfo(g, row.id)
    })
    on('ActivityGrowUpEventFinishReq', (c, r) => {
        const { row, g } = context(c, r)
        // StateTravelReady.OnTravelEnd sends this even when no event is active.
        // Leaving the travel page abandons today's remaining visits, not a day
        // of training; never grant an unfinished event's effects here.
        if (g.cur_event_data?.event_id) {
            const event = g.event_datas.find((x) => x.event_id === g.cur_event_data.event_id)
            ensure(event, 'No active cultivation event')
            event.cur_step = 0
            event.event_option_ids = []
            delete g.cur_event_data
        }
        g.cur_cost_expedition_count = 0
        catalog.notifyOne(c, row, false, { skipEconomy: true })
        return {}
    })
    on('ActivityGrowUpEndQueryReq', (c, r) => {
        const { row, g } = context(c, r)
        return system.endQuery(g, row.id)
    })
}
