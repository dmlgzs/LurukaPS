import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export function offerGrowupEvent(system, g, id, eventId) {
    const row = system.tables.get('game_events_cul_event').find((r) => r.systemId === id && r.id === eventId),
        first = system.eventSteps(eventId).find((step) => step.isFirstStep === 1)
    ensure(row && first, 'Cultivation authored event offer is unavailable', ErrorCode.GameConfig)
    const old = g.event_datas.find((event) => event.event_id === eventId)
    if (old && !old.finish) return
    if ((g.evt_records.find((event) => event.id === eventId)?.complete_cnt ?? 0) >= row.repeattime) return
    const offered = { event_id: eventId, finish: false, duration: row.duration }
    system.setEventStep(offered, first)
    g.event_datas = [...g.event_datas.filter((event) => event.event_id !== eventId), offered]
}
