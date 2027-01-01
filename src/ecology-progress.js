import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import timeoutPolicy from '../configs/ecology-timeout-policy.json' with { type: 'json' }
import repeatPolicy from '../configs/ecology-repeat-policy.json' with { type: 'json' }
import { discardDepartedEcologyStep } from './ecology-scene.js'

ensure(
    timeoutPolicy.version === 1 && typeof timeoutPolicy.enabled === 'boolean',
    'Invalid ecology timeout policy',
    ErrorCode.GameConfig,
)

ensure(
    repeatPolicy.version === 1 &&
        repeatPolicy.source === 'LOCAL' &&
        typeof repeatPolicy.enabled === 'boolean' &&
        repeatPolicy.cooldown === 'world_eep.cd-seconds-after-claim' &&
        repeatPolicy.limit === 'world_eep.repeatLimit-successful-claims-zero-unlimited',
    'Invalid ecology repeat policy',
    ErrorCode.GameConfig,
)

// Legacy saves have a single paid receipt. triggertimes also counts abandoned attempts.
export function repeatableClaims(row, event, progress, now) {
    if (
        !repeatPolicy.enabled ||
        event.status !== 1 ||
        progress?.claimed !== true ||
        event.id !== row.id ||
        progress.template_id !== event.template_id ||
        !Number.isSafeInteger(progress.claimed_at) ||
        progress.claimed_at < 0 ||
        !Number.isSafeInteger(row.cd) ||
        row.cd < 0 ||
        now < progress.claimed_at + row.cd ||
        !Number.isSafeInteger(row.repeatLimit) ||
        row.repeatLimit < 0
    )
        return 0
    const count = progress.claim_count === undefined ? 1 : progress.claim_count
    return Number.isSafeInteger(count) && count > 0 && (row.repeatLimit === 0 || count < row.repeatLimit) ? count : 0
}

export function ecologyEvent(c, id, generation) {
    const config = c.tables.find('world_eep', id)
    ensure(config, 'Ecology configuration is unavailable', ErrorCode.WorldInvalidEcologyConfig)
    ensure(
        config.worldMapID === c.state.world.map_id,
        'Ecology event is not in this world',
        ErrorCode.WorldInvalidEcology,
    )
    const ecology = c.state.ecology,
        event = ecology?.events?.[id]
    ensure(
        event && ecology.visible?.includes(id),
        'Ecology event was not published in the current world',
        ErrorCode.WorldInvalidEcology,
    )
    // 1.0 omits the tag. For a 1.1 process even an explicit zero refers
    // to one specific incarnation, including on a step-zero cancellation.
    ensure(
        generation === undefined || generation === (event.generation ?? 0),
        'Ecology event generation changed',
        ErrorCode.WorldInvalidEcology,
    )
    const template = c.tables.find('world_eep_template', event.template_id)
    ensure(template, 'Ecology template is unavailable', ErrorCode.WorldInvalidEcologyTemplate)
    const choices = String(config.templateList ?? '')
        .split('|')
        .filter(Boolean)
        .map((part) => part.split('#').map(Number))
    ensure(
        choices.length && choices.every((a) => a.length === 2 && a.every(Number.isSafeInteger) && a[0] > 0 && a[1] > 0),
        'Invalid ecology template list',
        ErrorCode.WorldInvalidEcologyConfig,
    )
    ensure(
        choices.some((a) => a[1] === template.id),
        'Saved ecology template does not belong to the event',
        ErrorCode.WorldInvalidEcology,
    )
    ensure(
        Number.isSafeInteger(template.stepMax) &&
            template.stepMax > 0 &&
            Number.isSafeInteger(template.jumpStep) &&
            template.jumpStep >= 0 &&
            template.jumpStep <= template.stepMax &&
            Number.isSafeInteger(template.overtime) &&
            template.overtime >= 0,
        'Invalid ecology step or timeout configuration',
        ErrorCode.WorldInvalidEcologyTemplate,
    )
    ensure(!template.randomStartStep, 'Ecology randomized start steps are not implemented', ErrorCode.FunctionClosed)
    ensure(
        event.id === id &&
            [event.step, event.status, event.timestamp, event.triggertimes].every(
                (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
            ) &&
            [0, 1].includes(event.status),
        'Invalid saved ecology event',
        ErrorCode.WorldInvalidEcology,
    )
    const progress = ecology.progress?.[id] ?? {
        template_id: template.id,
        last_step: event.step,
        terminal_reports: 0,
        ready: false,
        claimed: false,
    }
    ensure(
        progress.template_id === template.id &&
            Number.isSafeInteger(progress.last_step) &&
            progress.last_step >= 0 &&
            Number.isSafeInteger(progress.terminal_reports) &&
            progress.terminal_reports >= 0 &&
            progress.terminal_reports <= 2 &&
            typeof progress.ready === 'boolean' &&
            typeof progress.claimed === 'boolean' &&
            (progress.claim_count === undefined ||
                (Number.isSafeInteger(progress.claim_count) && progress.claim_count > 0)) &&
            (progress.started_at === undefined ||
                (Number.isSafeInteger(progress.started_at) && progress.started_at >= 0)),
        'Invalid saved ecology progress receipt',
        ErrorCode.WorldInvalidEcology,
    )
    return { config, template, event, progress, ecology }
}
export function saveEcology(c, id, event, progress) {
    const old = c.state.ecology
    c.state.ecology = { ...old, events: { ...old.events, [id]: event }, progress: { ...old.progress, [id]: progress } }
}
export function syncEcologyEvent(c, event, { remove = false } = {}) {
    c.pushBefore('CSProtoWorldEcologySync', {
        event_data: remove ? [] : [event],
        del_event: remove ? [event.id] : [],
        group_data: [],
        del_group: [],
    })
}
export function ecologyTimedOut(template, progress, now) {
    return (
        timeoutPolicy.enabled &&
        !progress.ready &&
        !progress.claimed &&
        progress.started_at !== undefined &&
        template.overtime > 0 &&
        now >= progress.started_at + template.overtime
    )
}
export function sweepExpiredEcology(c) {
    if (!timeoutPolicy.enabled) return
    const expired = []
    for (const id of c.state.ecology?.visible ?? []) {
        const row = c.tables.find('world_eep', id)
        if (row?.worldMapID !== c.state.world.map_id) continue
        const { template, event, progress } = ecologyEvent(c, id)
        if (!ecologyTimedOut(template, progress, c.now)) continue
        const next = { ...progress, last_step: 0, terminal_reports: 0, ready: false }
        delete next.started_at
        saveEcology(c, id, { ...event, step: 0, timestamp: c.now }, next)
        expired.push(id)
    }
    // The client applies event_data before del_event. Delete in a separate
    // packet, then let the stable refresh publish the reset event snapshot.
    if (expired.length)
        c.pushBefore('CSProtoWorldEcologySync', { event_data: [], del_event: expired, group_data: [], del_group: [] })
    return expired.length > 0
}
export function advanceEcology(c, request) {
    if (discardDepartedEcologyStep(c, request)) return {}
    const { template, event, progress } = ecologyEvent(c, request.id, request.generation),
        step = request.step ?? 0
    ensure(
        Number.isSafeInteger(step) && step >= 0 && step <= 0xffffffff,
        'Invalid ecology step',
        ErrorCode.WorldInvalidEcology,
    )
    if (event.status === 1 || progress.claimed) {
        if (step === 0) syncEcologyEvent(c, event, { remove: true })
        return {}
    }
    if (step === 0) {
        if (progress.ready) {
            saveEcology(c, event.id, event, { ...progress, closed: true })
            return {}
        }
        const next = { ...progress, last_step: 0, terminal_reports: 0, ready: false, closed: true }
        delete next.started_at
        saveEcology(c, event.id, { ...event, step: 0 }, next)
        syncEcologyEvent(c, c.state.ecology.events[event.id])
        return {}
    }
    // EEP can play presentation actions beyond its reward checkpoint. Once
    // completion is evidenced, these reports do not revoke or regrant loot.
    if (progress.ready) return {}
    ensure(
        !ecologyTimedOut(template, progress, c.now),
        'Ecology attempt timed out; refresh to restart',
        ErrorCode.WorldInvalidEcology,
    )
    // EEPUnit.GetStartStepIndex resumes at index zero until the checkpoint.
    // ExecuteProcessList reports that index plus one.
    const resumeStep = template.jumpStep > 0 && event.step >= template.jumpStep ? template.jumpStep : 1
    ensure(
        step <= template.stepMax &&
            (step === progress.last_step || step === progress.last_step + 1 || step === resumeStep),
        'Ecology step is out of sequence',
        ErrorCode.WorldInvalidEcology,
    )
    const next = { ...progress, last_step: step, closed: false }
    let triggers = event.triggertimes
    if (next.started_at === undefined) {
        next.started_at = c.now
        ensure(triggers < 0xffffffff, 'Ecology trigger count overflow', ErrorCode.WorldInvalidEcology)
        triggers++
    }
    // Moving back to the checkpoint abandons an unfinished terminal action.
    // Only its next entry and completion together make the reward claimable.
    next.terminal_reports = step === template.stepMax ? Math.min(2, next.terminal_reports + 1) : 0
    next.ready = next.terminal_reports === 2
    saveEcology(c, event.id, { ...event, step, timestamp: next.started_at, triggertimes: triggers }, next)
    syncEcologyEvent(c, c.state.ecology.events[event.id])
    return {}
}
