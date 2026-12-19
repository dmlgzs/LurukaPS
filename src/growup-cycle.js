import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
const ids = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
export function assistantLevel(system, assistant) {
    const rows = system.tables
        .get('game_events_cul_assistlevel')
        .filter((x) => x.assisId === assistant.assist_char_id)
        .sort((a, b) => a.bondLevel - b.bondLevel)
    ensure(rows.length, 'Cultivation assistant level table missing', ErrorCode.GameConfig)
    // TDGameEventsCulAssistlevelTable.GetLevel returns the FIRST level whose
    // needPoints is greater than the stored points, not the last passed row.
    return rows.find((x) => assistant.bond < x.needPoints) ?? rows.at(-1)
}
export function prepareGrowupCycle(system, entry, id, randomInt) {
    const g = entry.growup
    const key = `${g.guid}:${g.cur_stage}:${g.cur_growup_stage}:${g.action_count}`
    const runtime = (entry.growupRuntime ??= {})
    if (runtime.cycle === key) return false
    for (const option of g.train_options) option.assist_char_ids = []
    for (const assistant of g.assist_chars) {
        const row = assistantLevel(system, assistant)
        const choices = String(row.assistTrainWeight)
            .split('|')
            .map((x) => {
                const [option, weight] = x.split('#').map(Number)
                return { option, weight }
            })
        const choice = system.weighted(choices, 'weight', randomInt)
        const option = g.train_options.find((x) => x.train_option_id === choice.option)
        if (option) option.assist_char_ids.push(assistant.assist_char_id)
        assistant.is_bond_train = row.bondTrainProbability > 0 && randomInt(10000) < row.bondTrainProbability
    }
    runtime.cycle = key
    return true
}
export function normalizeGrowupEventSchedule(system, entry) {
    const g = entry.growup
    if (!g.cur_starting_id || g.cur_stage > 3) return
    const runtime = (entry.growupRuntime ??= {})
    if (runtime.eventScheduleVersion === 1 && !runtime.legacyFirstDayTravel) return
    ensure(
        [undefined, 1].includes(runtime.eventScheduleVersion) &&
            Number.isSafeInteger(g.cur_growup_stage) &&
            g.cur_growup_stage > 0,
        'Cultivation event schedule is malformed',
        ErrorCode.GameConfig,
    )
    const deferred = [...(runtime.deferredEvents ?? [])]
    if (g.cur_growup_stage === 1) {
        // Old servers exposed the first day's offers before any action. Keep
        // their exact choices privately until settlement; never retract an
        // entered/completed event or its already-issued rewards/history.
        g.event_datas = g.event_datas.filter((event) => {
            if (event.finish || g.cur_event_data?.event_id === event.event_id) return true
            const first = system.eventSteps(event.event_id).find((s) => s.isFirstStep === 1)
            if (!first || (event.cur_step && event.cur_step !== first.step)) return true
            if (!deferred.some((saved) => saved.event_id === event.event_id)) deferred.push(event)
            return false
        })
    }
    const continuing = g.cur_growup_stage === 1 && g.event_datas.some((event) => !event.finish)
    if (g.cur_growup_stage === 1 && !continuing) g.cur_cost_expedition_count = 0
    const next = {
        ...runtime,
        eventScheduleVersion: 1,
        eventsPreparedDay: runtime.eventsPreparedDay ?? g.cur_growup_stage,
        ...(deferred.length ? { deferredEvents: deferred } : {}),
    }
    if (continuing) next.legacyFirstDayTravel = true
    else delete next.legacyFirstDayTravel
    entry.growupRuntime = next
}
export function prepareGrowupEventDay(system, entry, id, randomInt) {
    const g = entry.growup,
        runtime = entry.growupRuntime
    ensure(
        runtime?.eventScheduleVersion === 1 &&
            Number.isSafeInteger(runtime.eventsPreparedDay) &&
            runtime.eventsPreparedDay > 0,
        'Cultivation event day is malformed',
        ErrorCode.GameConfig,
    )
    if (g.cur_stage > 3 || g.cur_growup_stage <= runtime.eventsPreparedDay || g.cur_growup_trail_stage === g.cur_stage)
        return false
    const deferred = runtime.deferredEvents ?? []
    ensure(Array.isArray(deferred), 'Deferred cultivation events are malformed', ErrorCode.GameConfig)
    const existing = new Set(g.event_datas.map((event) => event.event_id))
    for (const event of deferred)
        if (!existing.has(event.event_id)) {
            g.event_datas.push(event)
            existing.add(event.event_id)
        }
    const completed = g.event_datas.filter((event) => event.finish)
    system.populateEvents(g, id, randomInt)
    // The current client also consumes finished entries. Preserve them unless
    // the existing table/repeat policy actually offered a new instance of that ID.
    const offered = new Set(g.event_datas.map((event) => event.event_id))
    g.event_datas = [...completed.filter((event) => !offered.has(event.event_id)), ...g.event_datas]
    runtime.eventsPreparedDay = g.cur_growup_stage
    delete runtime.deferredEvents
    delete runtime.legacyFirstDayTravel
    return true
}
export function populateGrowupEvents(system, g, id, randomInt) {
    const rows = system.tables.get('game_events_cul_event').filter((x) => x.systemId === id)
    const old = g.event_datas ?? [],
        offered = old.filter((x) => !x.finish && x.duration > 0)
    const records = new Map(g.evt_records.map((x) => [x.id, x.complete_cnt]))
    const available = rows.filter(
        (row) => system.condition(row.unlockCondition, g) && (records.get(row.id) ?? 0) < row.repeattime,
    )
    const wire = (row) => {
        const first = system.eventSteps(row.id).find((step) => step.isFirstStep === 1)
        ensure(first, 'Missing cultivation event first step', ErrorCode.ActivityGrowUpInvalidEvent)
        const event = { event_id: row.id, finish: false, duration: row.duration }
        system.setEventStep(event, first)
        return event
    }
    const occupied = new Set(offered.map((x) => rows.find((r) => r.id === x.event_id)?.postype))
    const fixed = new Map()
    for (const row of available.filter((x) => x.eventType === 2 && !occupied.has(x.postype))) {
        if (old.some((x) => x.event_id === row.id && x.finish)) continue
        const pool = fixed.get(row.postype) ?? []
        pool.push(row)
        fixed.set(row.postype, pool)
    }
    // Fixed events also share authored map anchors. Keep their existing
    // priority, but select one table-weighted offer for each vacant location.
    for (const [position, pool] of fixed) {
        offered.push(wire(pool.length === 1 ? pool[0] : system.weighted(pool, 'randweight', randomInt)))
        occupied.add(position)
    }
    const pools = new Map()
    for (const row of available.filter((x) => x.eventType === 3 && x.randweight > 0 && !occupied.has(x.postype))) {
        const unlocked =
            g.unlock_events.includes(row.id) ||
            (row.heroId > 0 && g.assist_chars.some((x) => x.assist_char_id === row.heroId))
        if (!unlocked) continue
        const pool = pools.get(row.postype) ?? []
        pool.push(row)
        pools.set(row.postype, pool)
    }
    for (const pool of pools.values()) offered.push(wire(system.weighted(pool, 'randweight', randomInt)))
    g.event_datas = offered
}
export function growupCommonTriggers(system, g, id, context, randomInt) {
    const triggers = system.tables.get('game_events_cul_commontrigger').filter((x) => x.systemId === id)
    const effects = system.tables.get('game_events_cul_commoneffect').filter((x) => x.systemId === id)
    const done = new Set()
    for (const trigger of triggers) {
        const [kind, variant, result, detail] = ids(trigger.triggertiming)
        if (
            kind !== context.kind ||
            (variant !== context.variant && !(kind === 1 && variant === 5)) ||
            (result && result !== context.result) ||
            (detail && detail !== context.detail)
        )
            continue
        const candidates = effects.filter((x) => ids(x.triggertimingid).includes(trigger.triggertimingid))
        const groups = new Map()
        for (const row of candidates) {
            const pool = groups.get(row.commoneventgroup) ?? []
            pool.push(row)
            groups.set(row.commoneventgroup, pool)
        }
        for (const [group, pool] of groups) {
            if (done.has(group)) continue
            done.add(group)
            if (randomInt(10000) >= trigger.triggerchance) continue
            const chosen = pool.length === 1 ? pool[0] : system.weighted(pool, 'weight', randomInt)
            system.effects(g, id, chosen.triggereffect, randomInt)
        }
    }
}
