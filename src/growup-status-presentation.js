import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { growupStaminaLimit } from './growup-definition-index.js'
import { growupEventPresentation } from './growup-event-presentation.js'

function statusPresentation(tables, statuses = []) {
    return statuses.map((status) => {
        const source = tables.get('game_events_cul_status').find((row) => row.statusID === status.status_id)
        if (!source || source.duration <= 0 || source.duration >= 999) return { ...status }
        ensure(
            Number.isSafeInteger(status.cur_duration_time) &&
                status.cur_duration_time >= 0 &&
                status.cur_duration_time <= 0xffffffff,
            'Cultivation status remaining lifetime is damaged',
            ErrorCode.GameConfig,
        )
        // Saves retain remaining days. Current UI instead displays duration
        // minus curDurationTime. Project only the wire, including old snapshots.
        // A shorter current table lifetime must not rewrite an old saved clock.
        return { ...status, cur_duration_time: Math.max(0, source.duration - status.cur_duration_time) }
    })
}

export function growupDayStartPresentation(tables, snapshot) {
    if (!snapshot) return snapshot
    return { ...snapshot, statuses: statusPresentation(tables, snapshot.statuses) }
}

export function growupPresentation(tables, g, systemId) {
    const data = {
        ...g,
        // Both activities publish FinalScore only when PlayDone is true.
        // Intermediate star bonuses in the ledger are not a final rating.
        final_score: g.cur_growup_trail_stage > 3 ? g.final_score : '0',
        // RuntimeData.RefreshData copies this into LastTrialID. Earlier
        // examinations use the opening and difficulty, not an ending choice.
        select_trail_id: g.cur_stage >= 3 && g.cur_growup_trail_stage >= 3 ? g.select_trail_id : 0,
        event_datas: growupEventPresentation(tables, g),
        cur_stage: g.cur_stage === 4 && g.cur_growup_trail_stage === 4 ? 3 : g.cur_stage,
        growup_status: statusPresentation(tables, g.growup_status),
    }
    delete data.max_stamina_add
    if (systemId !== undefined)
        data.growup_stamina = { ...g.growup_stamina, max_stamina: growupStaminaLimit(tables, g, systemId) }
    if (g.day_start_snapshot) data.day_start_snapshot = growupDayStartPresentation(tables, g.day_start_snapshot)
    return data
}
