import { markAchievementSource } from './dirty-rows.js'
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'

const maximum = (1n << 64n) - 1n,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
function u64(value) {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return null
    const text = String(value ?? '')
    if (!/^(0|[1-9]\d*)$/.test(text)) return null
    const n = BigInt(text)
    return n <= maximum ? n : null
}
export function readSkillUseProgress(state, field, initial, diagnose) {
    const saved = state[field]
    if (saved === undefined) return typeof initial === 'function' ? initial(state) : initial
    if (
        !object(saved) ||
        saved.version !== 1 ||
        !object(saved.counts) ||
        !Object.entries(saved.counts).every(
            ([k, v]) => /^[1-9]\d*$/.test(k) && typeof v === 'string' && u64(v) !== null,
        )
    ) {
        diagnose('invalid-committed-counts')
        return null
    }
    return saved
}
export function countAcceptedSkillUse(
    c,
    { field, actor, request, slot, slots, readProgress, diagnose, onAccepted, increment = true },
) {
    try {
        if (typeof increment !== 'boolean') {
            diagnose('invalid-cast-count-decision')
            return false
        }
        const categories = slots ?? [slot]
        if (
            !Array.isArray(categories) ||
            !categories.length ||
            !categories.every((n) => uint(n) && n > 0) ||
            new Set(categories).size !== categories.length
        ) {
            diagnose('invalid-cast-count-categories')
            return false
        }
        const index = u64(request.verify_info?.battle_index),
            time = u64(request.op_time),
            verifyTime = u64(request.verify_info?.op_time)
        if (index === null || time === null || time === 0n || verifyTime !== time || index >> 32n !== BigInt(c.id)) {
            diagnose('missing-or-foreign-native-cast-identity')
            return false
        }
        const counter = Number(index & 0xffffffffn)
        if (!(counter > 0 && counter < 0x7fffffff)) {
            diagnose('unsupported-native-counter')
            return false
        }
        const saved = readProgress()
        if (!saved) return false
        const scope = currentBulletSourceScope(c),
            same = sameBulletSourceScope(saved.scope, scope)
        if (same && !object(saved.markers)) {
            diagnose('invalid-current-entry-markers')
            return false
        }
        const marker = same ? saved.markers[actor] : undefined
        if (marker !== undefined) {
            if (
                !object(marker) ||
                !uint(marker.counter) ||
                !marker.counter ||
                marker.counter >= 0x7fffffff ||
                u64(marker.op_time) === null
            ) {
                diagnose('invalid-current-cast-marker')
                return false
            }
            if (counter <= marker.counter) {
                if (counter < marker.counter && time > BigInt(marker.op_time))
                    diagnose('recycled-or-late-counter-without-new-entry')
                return false
            }
        }
        // A conditional source must also remember an accepted nonqualifying
        // cast. Replaying it after the condition changes cannot earn progress.
        const counts = increment ? { ...saved.counts } : saved.counts
        let changed = false
        if (increment)
            for (const category of categories) {
                const previous = BigInt(counts[category] ?? '0'),
                    next = previous < maximum ? previous + 1n : previous
                counts[category] = String(next)
                changed ||= next !== previous
            }
        markAchievementSource(c.state, field)
        c.state[field] = {
            ...saved,
            version: 1,
            counts,
            scope,
            markers: { ...(same ? saved.markers : {}), [actor]: { counter, op_time: String(time) } },
        }
        if (onAccepted)
            try {
                onAccepted({ actor, scope, time, counter })
            } catch {
                diagnose('accepted-consumer-unavailable')
            }
        return changed
    } catch {
        diagnose('current-cast-source-unavailable')
        return false
    }
}
