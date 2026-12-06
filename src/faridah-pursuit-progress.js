import policy from '../configs/faridah-pursuit-policy.json' with { type: 'json' }
import signatures from '../configs/faridah-effect-signatures.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'
import { nativeBuffCounter } from './native-buff-identity.js'
import { currentBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { finishConditionLeaves } from './finish-condition-engine.js'
import { boundedSet } from './combat-state.js'

observeArtifactSources('faridah-effect-signatures', signatures.sources)
const caches = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    effectId = 111001054,
    parentId = 111001589
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[faridah-pursuit] ' + JSON.stringify({ reason, action: 'preserve-effect-skip-unproven-statistic' }),
        )
    } catch {}
}
function native(value, owner) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) return null
    const n = BigInt(value)
    return n <= 0xffffffffffffffffn &&
        n >> 32n === BigInt(owner) &&
        (n & 0xffffffffn) > 0n &&
        (n & 0xffffffffn) < 0x7fffffffn
        ? n
        : null
}
function model(tables) {
    if (caches.has(tables)) return caches.get(tables)
    let result = null
    try {
        if (
            policy.version !== 1 ||
            policy.origin !== 'LOCAL' ||
            policy.enabled !== true ||
            policy.officiallyVerified !== false ||
            policy.condition !== 16059 ||
            policy.heroId !== 111001 ||
            policy.conditionName !== 'FaridahUseSkill' ||
            policy.source !== 'reported-pursuit-critical-buff-execution' ||
            policy.actors !== 'active-formation-heroes-including-active-trials' ||
            policy.amount !== 'one-per-native-incoming-effect-execution' ||
            policy.history !== 'new-accepted-executions-only' ||
            signatures.format !== 1 ||
            signatures.heroId !== 111001 ||
            signatures.elementId !== effectId ||
            signatures.model !== policy.source ||
            !Array.isArray(signatures.direct) ||
            !signatures.direct.length ||
            signatures.passive?.skillId !== 11100161 ||
            signatures.passive.parentElementId !== parentId ||
            signatures.passive.event !== 5 ||
            signatures.passive.condition !== 5 ||
            signatures.passive.sourceSkillId !== 11100105 ||
            tables.find('common_condition', 16059)?.name !== 'FaridahUseSkill' ||
            tables.find('common_condition', 16059)?.type !== 0 ||
            tables.find('hero', 111001)?.isUsable !== 1 ||
            !String(tables.find('hero', 111001).passiveSkillList).split('|').map(Number).includes(11100161)
        )
            throw Error('source model')
        const direct = new Map()
        for (const row of signatures.direct) {
            const key = `${row.skillId}:${row.executionOrdinal}`
            if (
                !uint(row.skillId) ||
                !row.skillId ||
                !uint(row.executionOrdinal) ||
                !row.executionOrdinal ||
                !Number.isInteger(row.behaviorId) ||
                row.behaviorId < -0x80000000 ||
                row.behaviorId > 0x7fffffff ||
                !tables.find('skill', row.skillId) ||
                direct.has(key)
            )
                throw Error('direct signature')
            direct.set(key, String(row.behaviorId))
        }
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition))
                if (leaf.length === 2 && leaf[0] === 16059 && uint(leaf[1]) && leaf[1]) targets.add(BigInt(leaf[1]))
        result = { direct, targets: [...targets] }
    } catch {
        diagnose('current-execution-source-unavailable')
    }
    caches.set(tables, result)
    return result
}
function progress(state) {
    const row = readSkillUseProgress(
        state,
        'faridahPursuitProgress',
        (s) => ({ version: 1, ownerId: s.player.basic_info.id, counts: {}, noticeRevision: 0 }),
        diagnose,
    )
    if (
        !row ||
        row.ownerId !== state.player.basic_info.id ||
        !uint(row.ownerId) ||
        !row.ownerId ||
        !Number.isSafeInteger(row.noticeRevision) ||
        row.noticeRevision < 0 ||
        row.noticeRevision >= Number.MAX_SAFE_INTEGER
    ) {
        diagnose('invalid-committed-owner-or-notice')
        return null
    }
    return row
}
export const faridahPursuitRule = (tables, tokens) =>
    Array.isArray(tokens) &&
    tokens.length === 2 &&
    tokens[0] === 16059 &&
    uint(tokens[1]) &&
    tokens[1] > 0 &&
    !!model(tables)
export function faridahPursuitValue(tables, state, tokens) {
    if (!faridahPursuitRule(tables, tokens)) return null
    const row = progress(state)
    if (!row) return null
    const count = BigInt(row.counts[16059] ?? '0')
    return Number(count > 0xffffffffn ? 0xffffffffn : count)
}
export const faridahPursuitCandidate = (e) =>
    (e.op === 1 || e.op === 7) && (e.buff?.cfg_id === effectId || e.buff?.cfg_id === parentId)

export function faridahPursuitObserver(c) {
    let initialized = false,
        before,
        binding,
        connection,
        heroes,
        published,
        parents,
        last = 0
    function initialize() {
        if (initialized) return !!before
        initialized = true
        if (c.state.sharedTeamRun || c.state.combat?.npcDuel || !(binding = model(c.tables))) return false
        before = progress(c.state)
        if (!before) return false
        connection = currentBulletSourceScope(c).connection
        const receipt = before.nativeReceipt
        if (receipt !== undefined) {
            if (
                !receipt ||
                receipt.version !== 1 ||
                typeof receipt.connection !== 'string' ||
                !/^[a-f0-9]{64}$/.test(receipt.connection) ||
                !uint(receipt.counter) ||
                receipt.counter <= 0 ||
                receipt.counter >= 0x7fffffff
            ) {
                diagnose('invalid-committed-native-receipt')
                before = null
                return false
            }
            if (receipt.connection === connection) last = receipt.counter
        }
        const manager = activeFormationManager(c.state),
            group = manager?.groups.find((g) => g.id === manager.cur_group),
            ids = new Set(group?.heros.map((row) => row.hero_id) ?? [])
        heroes = new Map()
        for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
            if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero)
        published = new Map()
        return true
    }
    function element(e) {
        if (!faridahPursuitCandidate(e)) return
        try {
            if (!initialize()) return
            const b = e.buff,
                verify = e.verify_info,
                hero = heroes.get(e.tar_id),
                index = native(verify?.battle_index, c.id),
                time = String(verify?.op_time ?? '0')
            if (
                hero?.conf_id !== 111001 ||
                b.executor_id !== hero.guid ||
                b.attacker_id !== hero.guid ||
                b.source_id !== hero.guid ||
                b.creator_id !== hero.guid ||
                index === null ||
                nativeBuffCounter(e.uniqueId, c.id) === null ||
                !/^[1-9]\d{0,19}$/.test(time) ||
                BigInt(time) > 0xffffffffffffffffn ||
                BigInt(time) < BigInt(c.state.combat.runtimeActivatedAtMs ?? '0')
            )
                return
            if (!published.has(hero.guid))
                published.set(
                    hero.guid,
                    new Set(heroPublishedSkills(c.tables, c.state, hero).map((row) => row.skill_id)),
                )
            if (!published.get(hero.guid).has(b.from_params)) return
            if (b.cfg_id === parentId) {
                if (e.op !== 1 || b.from_params !== 11100161 || verify.source_type !== 1) return
                if (!parents) {
                    const saved = c.state.combat.faridahPursuitParents
                    if (
                        saved !== undefined &&
                        (!saved ||
                            typeof saved !== 'object' ||
                            Array.isArray(saved) ||
                            Object.keys(saved).length > 128 ||
                            !Object.values(saved).every(
                                (row) =>
                                    row &&
                                    typeof row.connection === 'string' &&
                                    /^[a-f0-9]{64}$/.test(row.connection) &&
                                    native(row.index, c.id) !== null &&
                                    typeof row.actor === 'string' &&
                                    /^[1-9]\d{0,19}$/.test(row.actor),
                            ))
                    ) {
                        diagnose('invalid-current-trigger-receipts')
                        return
                    }
                    parents = { ...saved }
                }
                boundedSet(parents, e.uniqueId, { connection, index: verify.battle_index, actor: hero.guid }, 128)
                c.state.combat.faridahPursuitParents = parents
                return
            }
            let accepted = false
            if (verify.source_type === 1) {
                const related = native(verify.related_index, c.id)
                accepted =
                    related !== null &&
                    related < index &&
                    binding.direct.get(`${b.from_params}:${b.skill_index ?? 0}`) === String(verify.source_id)
            } else if (verify.source_type === 2 && b.from_params === 11100161) {
                const parent = c.state.combat.elements[e.parentUniqueId],
                    receipt = c.state.combat.faridahPursuitParents?.[e.parentUniqueId],
                    parentIndex = native(receipt?.index, c.id)
                accepted =
                    parent?.buff?.cfg_id === parentId &&
                    parent.tar_id === hero.guid &&
                    receipt?.connection === connection &&
                    receipt.actor === hero.guid &&
                    receipt.index === verify.related_index &&
                    parent.verify_info?.battle_index === receipt.index &&
                    parentIndex !== null &&
                    parentIndex < index &&
                    (b.from_type ?? 0) === 3
            }
            if (!accepted) {
                diagnose('unproven-pursuit-execution')
                return
            }
            const counter = Number(index & 0xffffffffn)
            if (counter <= last) return
            if (
                countAcceptedSkillUse(c, {
                    field: 'faridahPursuitProgress',
                    actor: hero.guid,
                    slot: 16059,
                    request: { op_time: verify.op_time, verify_info: verify },
                    readProgress: () => progress(c.state),
                    diagnose,
                })
            ) {
                last = counter
                c.state.faridahPursuitProgress = {
                    ...c.state.faridahPursuitProgress,
                    nativeReceipt: { version: 1, connection, counter },
                }
            }
        } catch {
            diagnose('current-execution-provenance-unavailable')
        }
    }
    function finish() {
        if (!before || !c.state.faridahPursuitProgress) return
        const next = c.state.faridahPursuitProgress,
            previous = BigInt(before.counts[16059] ?? '0'),
            current = BigInt(next.counts[16059] ?? '0')
        if (current > previous && binding.targets.some((target) => previous < target && current >= target))
            c.state.faridahPursuitProgress = { ...next, noticeRevision: before.noticeRevision + 1 }
    }
    return { element, finish }
}
