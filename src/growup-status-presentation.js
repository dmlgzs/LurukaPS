import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { growupStaminaLimit, growupStatus } from './growup-definition-index.js'
import { growupEventPresentation } from './growup-event-presentation.js'

function statusPresentation(tables, statuses = []) {
    return statuses.map((status) => {
        const source = growupStatus(tables, status.status_id)
        if (!source || source.duration <= 0) return { ...status }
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

export function growupPresentation(tables, g, systemId, history) {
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
    // RuntimeData.RefreshData consumes only train_options[].assist_char_ids.
    // Keep the actual roster for 10422 and archives, not in every activity snapshot.
    delete data.assist_chars
    // In 10400 the parent activity supplies the identity. 10433 still
    // returns its own activity_id along with the restored option history.
    if (g.cur_event_data) data.cur_event_data = { ...g.cur_event_data, activity_id: 0 }
    delete data.max_stamina_add
    if (systemId !== undefined) {
        data.growup_stamina = { ...g.growup_stamina, max_stamina: growupStaminaLimit(tables, g, systemId) }
        // The client displays actionCount - ActionDoCount. Completing the
        // last examination does not open a fresh day of training.
        if (g.cur_stage === 4 && g.cur_growup_trail_stage === 4) {
            const limit = tables.get('game_events_cul').find((row) => row.Id === systemId)?.actionCount
            ensure(
                Number.isSafeInteger(limit) && limit > 0 && limit <= 0xffffffff,
                'Invalid cultivation action count',
                ErrorCode.ActivityInvalidGrowUpConf,
            )
            data.action_count = limit
            // The local save uses the completed run's ID. A different run
            // with the same ending must not advertise the previous save.
            data.archive_guid = history?.archive?.find((slot) => slot.guid === g.guid)?.guid ?? '0'
        }
    }
    if (g.day_start_snapshot) data.day_start_snapshot = growupDayStartPresentation(tables, g.day_start_snapshot)
    return data
}
