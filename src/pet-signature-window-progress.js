import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/pet-signature-window-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'
import { sameBulletSourceScope } from './bullet-source-scope.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    maximum = 0xffffffffffffffffn,
    models = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[pet-signature-window] ' + JSON.stringify({ reason, action: 'preserve-cast-skip-unproven-window' }),
        )
    } catch {}
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled === true &&
        policy.officiallyVerified === false &&
        policy.condition === 13082 &&
        policy.clock === 'accepted-native-now-millisecond' &&
        policy.entry === 'same-connection-map-entry' &&
        policy.boundary === 'inclusive' &&
        policy.actors === 'reuse-selected-pet-signature-acceptance' &&
        policy.history === 'new-accepted-casts-only-no-count-backfill' &&
        uint(policy.maxDurationSeconds) &&
        policy.maxDurationSeconds > 0 &&
        uint(policy.maxSamples) &&
        policy.maxSamples > 0
    )
}
function syntax(tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 13082 &&
        tokens[1] > 0 &&
        tokens[1] <= policy.maxDurationSeconds &&
        tokens[2] > 0 &&
        tokens[2] <= policy.maxSamples
    )
}
function model(tables) {
    if (!models.has(tables)) {
        const windows = new Map()
        if (enabled() && tables.find('common_condition', 13082)?.name === 'PetBattleSkillInTime')
            for (const row of tables.get('achievement'))
                for (const tokens of finishConditionLeaves(row.finishCondition)) {
                    if (!syntax(tokens)) continue
                    if (!windows.has(tokens[1])) windows.set(tokens[1], new Set())
                    windows.get(tokens[1]).add(tokens[2])
                }
        const capacities = [...windows.values()].flatMap((values) => [...values])
        models.set(tables, {
            windows,
            capacity: Math.max(0, ...capacities),
            maxMillis: BigInt(Math.max(0, ...windows.keys())) * 1000n,
        })
    }
    return models.get(tables)
}
function time(value) {
    return typeof value === 'string' && value.length <= 20 && /^[1-9]\d*$/.test(value) && BigInt(value) <= maximum
}
function progress(state) {
    const root = state.petSkillWindowProgress
    if (root === undefined) return { version: 1, revision: 0, noticeRevision: 0, best: {}, samples: [] }
    try {
        if (
            !object(root) ||
            root.version !== 1 ||
            !safe(root.revision) ||
            !safe(root.noticeRevision) ||
            root.noticeRevision > root.revision ||
            !object(root.best) ||
            Object.keys(root.best).length > policy.maxDurationSeconds ||
            !Object.entries(root.best).every(
                ([key, n]) => /^[1-9]\d*$/.test(key) && uint(Number(key)) && uint(n) && n <= policy.maxSamples,
            ) ||
            !Array.isArray(root.samples) ||
            root.samples.length === 0 ||
            root.samples.length > policy.maxSamples ||
            !root.samples.every((v, i) => time(v) && (i === 0 || BigInt(v) >= BigInt(root.samples[i - 1]))) ||
            !time(root.lastTime) ||
            root.samples.at(-1) !== root.lastTime ||
            !sameBulletSourceScope(root.scope, root.scope)
        ) {
            diagnose('invalid-committed-window')
            return null
        }
    } catch {
        diagnose('invalid-committed-window')
        return null
    }
    return root
}
export function petSignatureWindowRule(tables, tokens) {
    return (
        enabled() &&
        syntax(tokens) &&
        model(tables).windows.has(tokens[1]) &&
        tokens[2] <= Math.max(...model(tables).windows.get(tokens[1]))
    )
}
export function petSignatureWindowValue(tables, state, tokens) {
    if (!petSignatureWindowRule(tables, tokens)) return null
    const root = progress(state)
    return root ? (root.best[tokens[1]] ?? 0) : null
}
// Only the common accepted-skill-use source calls this consumer. A counter
// total, stopped skill, or replay is not a new point in a time sequence.
export function recordPetSignatureWindow(c, event) {
    if (!enabled()) return false
    try {
        const config = model(c.tables),
            saved = progress(c.state)
        if (!saved || !config.capacity || saved.revision === Number.MAX_SAFE_INTEGER) return false
        if ([...config.windows].every(([seconds, targets]) => (saved.best[seconds] ?? 0) >= Math.max(...targets)))
            return false
        if (typeof event.time !== 'bigint' || event.time <= 0n || event.time > maximum) return false
        const same = saved.scope !== undefined && sameBulletSourceScope(saved.scope, event.scope)
        if (same && event.time < BigInt(saved.lastTime)) {
            diagnose('backward-native-time')
            return false
        }
        const samples = (same ? saved.samples : [])
            .filter((value) => event.time - BigInt(value) <= config.maxMillis)
            .concat(String(event.time))
            .slice(-config.capacity)
        const best = { ...saved.best }
        let notify = false
        for (const [seconds, targets] of config.windows) {
            const count = samples.filter((value) => event.time - BigInt(value) <= BigInt(seconds) * 1000n).length
            const previous = best[seconds] ?? 0,
                next = Math.max(previous, count)
            if ([...targets].some((target) => previous < target && next >= target)) notify = true
            best[seconds] = next
        }
        markAchievementSource(c.state, 'pet-signature-window')
        c.state.petSkillWindowProgress = {
            version: 1,
            revision: saved.revision + 1,
            noticeRevision: saved.noticeRevision + Number(notify),
            scope: { ...event.scope },
            lastTime: String(event.time),
            samples,
            best,
        }
        return true
    } catch {
        diagnose('current-window-source-unavailable')
        return false
    }
}
