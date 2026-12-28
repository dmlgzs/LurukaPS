const shifted = (value, delta) => (Number.isFinite(value) ? value + delta : value)
const deadline = (value, delta) => (value ? shifted(value, delta) : value)
const map = (entries, fn) => Object.fromEntries(Object.entries(entries ?? {}).map(([key, value]) => [key, fn(value)]))

// Entity/campaign clocks shared by world pause and summon performance pause.
// Action points, summon GCD and the performing hero's skill clocks are separate.
export function shiftArenaSimulationClocks(run, ms, phase = 4) {
    const delta = ms / 1000
    const shiftedRun = {
        ai_next_at: deadline(run.ai_next_at, ms),
        pet_ai: map(run.pet_ai, (value) => ({
            ...value,
            ready_at: shifted(value.ready_at, ms),
            gcd_until: deadline(value.gcd_until, ms),
            cooldowns: map(value.cooldowns, (value) => deadline(value, ms)),
            groups: map(value.groups, (value) => deadline(value, ms)),
        })),
        pet_sp: map(run.pet_sp, (value) => ({
            ...value,
            at: shifted(value.at, ms),
            lock_until: deadline(value.lock_until, ms),
        })),
        sp_effects: map(run.sp_effects, (value) => ({
            ...value,
            expires_ms:
                value.expires_ms === null ? null : (BigInt(value.expires_ms) + BigInt(Math.round(ms))).toString(),
        })),
        in_fight: map(run.in_fight, (value) => ({
            ...value,
            entered_report_at: value.entered_report_at ?? value.entered_at,
            entered_at: shifted(value.entered_at, delta),
        })),
        controls: map(run.controls, (value) => ({
            ...value,
            expires_ms:
                value.expires_ms === null ? null : (BigInt(value.expires_ms) + BigInt(Math.round(ms))).toString(),
        })),
        last_tick: undefined,
        ...(run.scoreOutcome ? { scoreOutcome: { ...run.scoreOutcome, atMs: run.scoreOutcome.atMs + ms } } : {}),
    }
    for (const field of phase === 3
        ? ['first_until']
        : ['regular_started_at', 'end_at', 'score_at', 'score_next_at', 'score_empty_since'])
        if (run[field] !== undefined) shiftedRun[field] = shifted(run[field], delta)
    return shiftedRun
}
