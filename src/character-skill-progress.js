import policy from '../configs/character-skill-progress-policy.json' with { type: 'json' }
import { matchesHeroSkillEvidence } from './hero-skill-evidence.js'
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

const caches = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v)
export const characterSkillConditionKinds = Object.freeze([16053])
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[character-skill] ' + JSON.stringify({ reason, action: 'keep-cast-skip-unproven-statistic' }))
    } catch {}
}
function catalogue(tables) {
    if (!policy.enabled) return null
    if (
        policy.version !== 1 ||
        policy.origin !== 'LOCAL' ||
        policy.officiallyVerified !== false ||
        policy.model !== 'accepted-equipped-character-tag-start' ||
        policy.actors !== 'active-formation-heroes-including-active-trials' ||
        policy.history !== 'new-accepted-starts-only' ||
        !Array.isArray(policy.entries)
    ) {
        diagnose('unsupported-source-policy')
        return null
    }
    if (caches.has(tables)) return caches.get(tables)
    const candidates = new Map(),
        conditions = new Map(),
        byHero = new Map(),
        targets = new Map()
    for (const row of policy.entries)
        if (object(row) && positive(row.condition))
            candidates.set(row.condition, candidates.has(row.condition) ? null : row)
    for (const row of candidates.values()) {
        if (
            !row ||
            !characterSkillConditionKinds.includes(row.condition) ||
            !positive(row.heroId) ||
            !positive(row.tag) ||
            tables.find('common_condition', row.condition)?.name !== row.conditionName ||
            tables.find('common_condition', row.condition)?.type !== 0 ||
            !tables.find('hero', row.heroId)
        ) {
            diagnose('current-condition-mapping-unavailable')
            continue
        }
        conditions.set(row.condition, row)
        if (!byHero.has(row.heroId)) byHero.set(row.heroId, [])
        byHero.get(row.heroId).push(row)
        targets.set(row.condition, new Set())
    }
    // Thresholds are static configuration. Ordinary accepted casts keep the
    // original delayed-save cadence; only crossing a configured target forces
    // durability alongside its notification.
    for (const row of tables.get('achievement'))
        for (const tokens of finishConditionLeaves(row.finishCondition))
            if (tokens.length === 2 && positive(tokens[1]) && conditions.has(tokens[0]))
                targets.get(tokens[0]).add(BigInt(tokens[1]))
    const result = { conditions, byHero, targets }
    caches.set(tables, result)
    return result
}
function progress(state) {
    const root = readSkillUseProgress(
        state,
        'characterSkillUseProgress',
        (s) => ({ version: 1, ownerId: s.player.basic_info.id, counts: {}, noticeRevision: 0 }),
        diagnose,
    )
    if (!root) return null
    if (
        root.ownerId !== state.player.basic_info.id ||
        !positive(root.ownerId) ||
        !Number.isSafeInteger(root.noticeRevision ?? 0) ||
        (root.noticeRevision ?? 0) < 0 ||
        (root.noticeRevision ?? 0) >= Number.MAX_SAFE_INTEGER
    ) {
        diagnose('invalid-committed-owner-or-notice-revision')
        return null
    }
    return root
}
export function characterSkillRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        positive(tokens[1]) &&
        catalogue(tables)?.conditions.has(tokens[0]) === true
    )
}
export function characterSkillValue(tables, state, tokens) {
    if (!characterSkillRule(tables, tokens)) return null
    const root = progress(state)
    if (!root) return null
    const count = BigInt(root.counts[tokens[0]] ?? '0')
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
export function recordAcceptedCharacterSkill(c, hero, request, proof) {
    if (!matchesHeroSkillEvidence(proof, c, hero, request)) return false
    try {
        const model = catalogue(c.tables),
            categories = model?.byHero
                .get(hero.conf_id)
                ?.filter((row) => proof.tags.includes(row.tag))
                .map((row) => row.condition)
        if (!categories?.length) return false
        const before = progress(c.state)
        if (!before) return false
        const changed = countAcceptedSkillUse(c, {
            field: 'characterSkillUseProgress',
            actor: hero.guid,
            request,
            slots: categories,
            readProgress: () => progress(c.state),
            diagnose,
        })
        if (!changed) return false
        const next = c.state.characterSkillUseProgress
        let notify = false,
            crossed = false
        for (const kind of categories) {
            const previous = BigInt(before.counts[kind] ?? '0'),
                current = BigInt(next.counts[kind])
            for (const target of model.targets.get(kind))
                if (previous < target) {
                    notify = true
                    crossed ||= current >= target
                }
        }
        if (crossed) c.state.characterSkillUseProgress = { ...next, noticeRevision: (before.noticeRevision ?? 0) + 1 }
        // Continue keeping real counters after completion without cloning the
        // achievement ledger for progress that is already capped on the UI.
        return notify
    } catch {
        diagnose('accepted-character-source-unavailable')
        return false
    }
}
