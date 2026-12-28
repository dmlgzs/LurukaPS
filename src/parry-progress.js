import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/parry-progress-policy.json' with { type: 'json' }
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'
import { isPlayerDamageSource } from './damage-owner.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0,
    maximum = 0xffffffffffffffffn,
    initial = Object.freeze({ version: 1, count: '0', revision: 0, milestoneRevision: 0, recent: Object.freeze([]) }),
    milestones = new WeakMap(),
    warned = new Set()
function diagnose(state, reason) {
    const id = state.player?.basic_info?.id ?? null,
        key = String(id) + ':' + reason
    if (warned.has(key)) return
    if (warned.size >= 1024) warned.delete(warned.values().next().value)
    warned.add(key)
    try {
        console.warn(
            '[parry-progress] ' +
                JSON.stringify({ account_id: id, reason, action: 'preserve-defense-skip-unproven-statistic' }),
        )
    } catch {}
}
function enabled() {
    return (
        policy?.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled === true &&
        policy.officiallyVerified === false &&
        policy.condition === 15051 &&
        policy.source === 'accepted-native-perfect-defense-report' &&
        policy.actors === 'owned-defender-and-configured-or-admitted-hostile-target' &&
        policy.dedup === 'recent-nonzero-transport-sequences-per-entry' &&
        uint(policy.receiptLimit) &&
        policy.receiptLimit > 0 &&
        policy.receiptLimit <= 1024 &&
        policy.history === 'new-qualified-reports-only'
    )
}
function progress(state) {
    const root = state.parryProgress
    if (root === undefined) return initial
    try {
        if (
            !root ||
            typeof root !== 'object' ||
            Array.isArray(root) ||
            root.version !== 1 ||
            typeof root.count !== 'string' ||
            root.count.length > 20 ||
            !/^(0|[1-9]\d*)$/.test(root.count) ||
            BigInt(root.count) > maximum ||
            !safe(root.revision) ||
            !safe(root.milestoneRevision) ||
            root.milestoneRevision > root.revision ||
            !Array.isArray(root.recent) ||
            root.recent.length > 1024 ||
            !root.recent.every((n) => uint(n) && n > 0) ||
            new Set(root.recent).size !== root.recent.length ||
            (root.recent.length > 0 && root.scope === undefined) ||
            (root.scope !== undefined && !sameBulletSourceScope(root.scope, root.scope))
        ) {
            diagnose(state, 'invalid-committed-progress')
            return null
        }
    } catch {
        diagnose(state, 'invalid-committed-progress')
        return null
    }
    return root
}
export function parryProgressRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(uint) &&
        tokens[0] === 15051 &&
        tokens[1] > 0 &&
        tables.find('common_condition', 15051)?.name === 'SpecialkParry'
    )
}
export function parryProgressValue(tables, state, tokens) {
    if (!parryProgressRule(tables, tokens)) return null
    const root = progress(state)
    if (!root) return null
    const count = BigInt(root.count)
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
function thresholds(tables) {
    if (!milestones.has(tables)) {
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (parryProgressRule(tables, tokens)) targets.add(BigInt(tokens[1]))
        milestones.set(tables, [...targets])
    }
    return milestones.get(tables)
}
function hostileTarget(c, target, definition) {
    const id = BigInt(target),
        kind = Number(id >> 56n)
    if (![3, 4, 7].includes(kind)) return false
    const cached = c.state.combat?.entities?.[target],
        data = definition ?? (cached?.uuid === target ? cached : null)
    if (
        !data ||
        !uint(data.pack_id) ||
        data.pack_id === 0 ||
        !uint(data.config_id) ||
        data.config_id === 0 ||
        data.object_id !== Number(id & 0xffffffffn) ||
        data.slot !== Number((id >> 32n) & 0xffffffn)
    )
        return false
    const pack = c.tables.find('enemy_pack', data.pack_id)
    return !!pack && pack.ECampType !== 2 && (pack.enemyId || pack.id) === data.config_id
}
// The original handler has already admitted both actors and retained its
// bounded pair telemetry. A dead admitted attacker can still be the target of
// the successful reflected hit that queued this late-frame native report.
export function recordAcceptedParry(c, { defender, target, definition }) {
    if (
        !enabled() ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel ||
        c.state.combat?.map_id !== c.state.world.map_id
    )
        return false
    try {
        if (
            !isPlayerDamageSource(c.state, defender) ||
            isPlayerDamageSource(c.state, target) ||
            !hostileTarget(c, target, definition)
        )
            return false
        if (!uint(c.requestSequence) || c.requestSequence === 0) {
            diagnose(c.state, 'missing-native-frame-identity')
            return false
        }
        const saved = progress(c.state)
        if (!saved || saved.revision === Number.MAX_SAFE_INTEGER || BigInt(saved.count) === maximum) return false
        const scope = currentBulletSourceScope(c),
            same = saved.scope !== undefined && sameBulletSourceScope(saved.scope, scope),
            recent = same ? saved.recent : []
        if (recent.includes(c.requestSequence)) return false
        const count = BigInt(saved.count),
            next = count + 1n
        let milestone = false
        try {
            milestone = thresholds(c.tables).some((target) => count < target && next >= target)
        } catch {
            diagnose(c.state, 'current-parry-targets-unavailable')
        }
        markAchievementSource(c.state, 'parry-success')
        c.state.parryProgress = {
            ...saved,
            version: 1,
            count: String(next),
            revision: saved.revision + 1,
            milestoneRevision: saved.milestoneRevision + Number(milestone),
            scope,
            recent: [...recent, c.requestSequence].slice(-policy.receiptLimit),
            last: { defender, target, map_id: c.state.world.map_id, sequence: c.requestSequence, time: c.now },
        }
        return true
    } catch {
        diagnose(c.state, 'current-parry-source-unavailable')
        return false
    }
}
