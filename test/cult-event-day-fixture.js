import assert from 'node:assert/strict'

// Independent post-first-day checkpoint for event-only protocol tests. It
// grants no training, rest, event or trial rewards and does not replay a run.
export function enterCultEventDay(f, activity = 60001) {
    f.store.transact(f.session.id, 0, (state) => {
        const entry = state.activities[activity],
            g = entry.growup
        assert.equal(g.cur_growup_stage, 1)
        assert.equal(g.action_count, 0)
        assert(!g.cur_event_data)
        g.cur_growup_stage = 2
        g.cur_cost_expedition_count = f.game.activities.growup.config(activity).expeditionCount
        delete entry.growupRuntime.eventsDay // Recover guaranteed day-unlocks only.
    })
    return f.call('ActivityGrowUpEnterReq', { activity_id: activity })
}
