// Callers own identity, clock ordering, schema and scope validation. This
// shared calculation keeps only the number of samples required by the table.
export function advanceNativeCountWindow({ samples, best, windows, capacity, maxMillis }, time, amount = 1) {
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(capacity) || capacity <= 0)
        throw Error('Invalid native window amount or capacity')
    const nextSamples = samples
            .filter((value) => time - BigInt(value) <= maxMillis)
            .concat(amount === 1 ? String(time) : new Array(Math.min(amount, capacity)).fill(String(time)))
            .slice(-capacity),
        nextBest = { ...best }
    let notify = false,
        changed = false
    for (const [seconds, targets] of windows) {
        const count = nextSamples.filter((value) => time - BigInt(value) <= BigInt(seconds) * 1000n).length,
            previous = best[seconds] ?? 0,
            next = Math.max(previous, count)
        if ([...targets].some((target) => previous < target && next >= target)) notify = true
        changed ||= previous !== next
        nextBest[seconds] = next
    }
    return { samples: nextSamples, best: nextBest, notify, changed }
}
