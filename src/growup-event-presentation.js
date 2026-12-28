const catalogs = new WeakMap()

export function growupEventPresentation(tables, g) {
    let events = catalogs.get(tables)
    if (!events) {
        events = new Map(tables.get('game_events_cul_event').map((row) => [row.id, row]))
        catalogs.set(tables, events)
    }
    const offered = g.event_datas ?? [],
        selected = new Map()
    for (const event of offered) {
        const row = events.get(event.event_id)
        if (event.finish || !row || ![2, 3].includes(row.eventType)) continue
        if (!selected.has(row.postype) || event.event_id === g.cur_event_data?.event_id)
            selected.set(row.postype, event)
    }
    // Old saves may already contain overlapping offers. Keep every saved
    // record and its lifetime/rewards, but only display one at each anchor.
    // An entered event takes precedence; completing it reveals the next offer.
    return offered.filter((event) => {
        const row = events.get(event.event_id)
        return event.finish || !row || ![2, 3].includes(row.eventType) || selected.get(row.postype) === event
    })
}
