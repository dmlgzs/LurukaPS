import policy from '../configs/starborn-copy-policy.json' with { type: 'json' }
import sources from '../configs/starborn-copy-sources.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { nativeExecutionIndex, nativeExecutionReceiptCounter } from './native-execution-identity.js'
import { nativeBuffCounter } from './native-buff-identity.js'
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { playerDamageSourceMatcher } from './damage-owner.js'
import { findEffect } from './damage-journal.js'
import { arenaElementMetadata } from './npc-kibo-elements.js'
import { readDraftField, markAchievementSource } from './dirty-rows.js'
import { finishConditionLeaves } from './finish-condition-engine.js'

observeArtifactSources('starborn-copy-sources', sources.sources)
const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    safe = (v) => Number.isSafeInteger(v) && v >= 0,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    models = new WeakMap(),
    warned = new Set(),
    rootIds = new Set(sources.direct.map((r) => r.element)),
    count = (mask) => {
        let n = 0
        for (; mask; mask &= mask - 1) n++
        return n
    },
    key = (hero, skill, ordinal, behavior) => `${hero}:${skill}:${ordinal}:${behavior}`
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[starborn-copy] ' + JSON.stringify({ reason, action: 'preserve-elements-skip-unproven-statistic' }),
        )
    } catch {}
}
function binding(tables) {
    if (models.has(tables)) return models.get(tables)
    let result = null
    try {
        const avatars = new Set(
                tables
                    .get('game')
                    .filter((r) => ['AVATAR_HERO_ID_FEMALE', 'AVATAR_HERO_ID_MALE'].includes(r.title))
                    .map((r) => Number(r.value)),
            ),
            direct = new Map(),
            receivers = new Map()
        if (
            policy.version !== 1 ||
            policy.origin !== 'LOCAL' ||
            policy.enabled !== true ||
            policy.userApproved !== true ||
            policy.selectedOption !== 'A' ||
            policy.condition !== 16051 ||
            policy.amount !== 'distinct-actually-gained-attribute-types-including-linked-full-stack-random-result' ||
            policy.history !== 'new-qualified-copy-results-only' ||
            sources.version !== 1 ||
            sources.model !== 'qualified-avatar-copy-and-canonical-receiver-gain' ||
            tables.find('common_condition', 16051)?.name !== policy.conditionName ||
            tables.find('common_condition', 16051)?.type !== 0 ||
            avatars.size !== 2 ||
            sources.direct.length !== 2 ||
            sources.receivers.length !== 9
        )
            throw Error('copy model')
        for (const r of sources.direct) {
            const identity = key(r.hero, r.skill, r.skillIndex, r.behavior)
            if (
                !avatars.has(r.hero) ||
                !tables.find('skill', r.skill) ||
                !uint(r.skillIndex) ||
                !Number.isInteger(r.behavior) ||
                r.behavior < -0x80000000 ||
                r.behavior > 0x7fffffff ||
                !uint(r.element) ||
                !r.element ||
                !uint(r.overflow) ||
                !r.overflow ||
                r.amount !== 1 ||
                !uint(r.compare) ||
                !r.compare ||
                direct.has(identity) ||
                arenaElementMetadata(r.element).type !== 'ConfigTSpecialElementParams' ||
                arenaElementMetadata(r.overflow).type !== 'ConfigTSpecialElementParams'
            )
                throw Error('copy source')
            direct.set(identity, r)
        }
        for (const [i, r] of [...sources.receivers].sort((a, b) => a.id - b.id).entries()) {
            if (
                !uint(r.id) ||
                !r.id ||
                !uint(r.maximum) ||
                !r.maximum ||
                receivers.has(r.id) ||
                r.type !== 'ConfigTStackElementParams' ||
                r.combineType !== 4 ||
                r.snapshot !== false ||
                r.asset !== `Assets/ResourcesAssets/Config/Battle/Element/Assets/ast_${r.id}.asset`
            )
                throw Error('receiver')
            receivers.set(r.id, { ...r, bit: 1 << i })
        }
        const targets = new Set()
        for (const row of tables.get('achievement'))
            for (const leaf of finishConditionLeaves(row.finishCondition))
                if (leaf.length === 2 && leaf[0] === 16051 && uint(leaf[1]) && leaf[1] > 0 && leaf[1] <= receivers.size)
                    targets.add(leaf[1])
        result = { direct, receivers, targets, maximumMask: (1 << receivers.size) - 1 }
    } catch {
        diagnose('current-copy-model-unavailable')
    }
    models.set(tables, result)
    return result
}
function progress(state, model) {
    const r = state.starbornCopyProgress,
        ownerId = state.player.basic_info.id
    if (r === undefined) return { version: 1, ownerId, mask: 0, revision: 0, noticeRevision: 0 }
    if (
        !object(r) ||
        r.version !== 1 ||
        r.ownerId !== ownerId ||
        !uint(r.mask) ||
        r.mask > model.maximumMask ||
        !safe(r.revision) ||
        !safe(r.noticeRevision) ||
        r.noticeRevision > r.revision
    ) {
        diagnose('invalid-copy-progress')
        return null
    }
    return r
}
export const starbornCopyRule = (tables, tokens) =>
    !!binding(tables) &&
    Array.isArray(tokens) &&
    tokens.length === 2 &&
    tokens[0] === 16051 &&
    uint(tokens[1]) &&
    tokens[1] > 0 &&
    tokens[1] <= sources.receivers.length
export function starbornCopyValue(tables, state, tokens) {
    if (!starbornCopyRule(tables, tokens)) return null
    const r = progress(state, binding(tables))
    return r ? count(r.mask) : null
}
export const starbornCopyCandidate = (e) => e.op === 1 && rootIds.has(e.buff?.cfg_id)
export function clearStarbornCopySource(c, request) {
    const r = c.state.combat?.starbornCopyRuntime,
        index = nativeExecutionIndex(request?.verify_info?.battle_index, c.id)
    if (r?.pending && index !== null && Number(index & 0xffffffffn) > r.lastSeen)
        c.state.combat.starbornCopyRuntime = { ...r, pending: null }
}
export function starbornCopyObserver(c) {
    let runtime,
        model,
        scope,
        saved,
        mask,
        heroes,
        credited = 0
    const published = new Map(),
        owned = playerDamageSourceMatcher(c.state)
    function initialize() {
        if (runtime) return true
        if (
            c.sharedBattle ||
            c.state.sharedTeamRun ||
            c.state.combat?.npcDuel ||
            !(model = binding(c.tables)) ||
            !(saved = progress(c.state, model)) ||
            saved.revision === Number.MAX_SAFE_INTEGER ||
            saved.mask === model.maximumMask
        )
            return false
        scope = currentBulletSourceScope(c)
        const old = c.state.combat.starbornCopyRuntime,
            receipt = nativeExecutionReceiptCounter(saved.nativeReceipt, scope.connection)
        if (
            receipt === null ||
            (old !== undefined &&
                (!object(old) ||
                    old.version !== 1 ||
                    !uint(old.lastSeen) ||
                    old.lastSeen >= 0x7fffffff ||
                    !sameBulletSourceScope(old.scope, old.scope) ||
                    (old.pending !== null && !object(old.pending))))
        ) {
            diagnose('invalid-copy-runtime')
            return false
        }
        const same = old?.scope.connection === scope.connection
        const pending = same && sameBulletSourceScope(old.scope, scope) ? old.pending : null
        runtime = {
            version: 1,
            scope,
            lastSeen: Math.max(receipt, same ? old.lastSeen : 0),
            pending: pending ? { ...pending, awaiting: pending.awaiting ? { ...pending.awaiting } : null } : null,
        }
        mask = saved.mask
        return true
    }
    function heroFor(id) {
        if (!heroes) {
            const manager = activeFormationManager(c.state),
                group = manager?.groups.find((g) => g.id === manager.cur_group),
                ids = new Set(group?.heros.map((r) => r.hero_id) ?? []),
                roster = readDraftField(readDraftField(c.state.player, 'heros_info'), 'heros') ?? []
            heroes = new Map()
            for (const h of [...roster, ...temporaryHeroes(c.state)])
                if (ids.has(h.guid)) heroes.set(h.guid, heroes.has(h.guid) ? null : h)
        }
        return heroes.get(id)
    }
    function native(e) {
        const index = nativeExecutionIndex(e.verify_info?.battle_index, c.id),
            t = e.verify_info?.op_time
        return index !== null &&
            nativeBuffCounter(e.uniqueId, c.id) !== null &&
            typeof t === 'string' &&
            /^[1-9]\d{0,19}$/.test(t) &&
            BigInt(t) <= 0xffffffffffffffffn &&
            BigInt(t) >= BigInt(c.state.combat.runtimeActivatedAtMs ?? '0')
            ? index
            : null
    }
    const roles = (e, actor, target) =>
        e.buff?.attacker_id === actor &&
        e.buff.source_id === actor &&
        e.buff.creator_id === actor &&
        e.buff.executor_id === target &&
        e.tar_id === target &&
        e.buff.from_type === 1
    function container(id) {
        return id === String(c.id) || id === String((24n << 56n) | BigInt(c.id))
    }
    function source(e) {
        const index = native(e),
            b = e.buff,
            v = e.verify_info
        if (index === null || Number(index & 0xffffffffn) <= runtime.lastSeen) return
        runtime.pending = null
        const h = heroFor(e.tar_id),
            r = h && model.direct.get(key(h.conf_id, b.from_params, b.skill_index ?? 0, String(v.source_id))),
            related = nativeExecutionIndex(v.related_index, c.id)
        if (!r || !roles(e, h.guid, h.guid) || v.source_type !== 1 || related === null || related >= index) return
        if (!published.has(h.guid))
            published.set(h.guid, new Set(heroPublishedSkills(c.tables, c.state, h).map((r) => r.skill_id)))
        if (!published.get(h.guid).has(r.skill)) return
        runtime.lastSeen = Number(index & 0xffffffffn)
        runtime.pending = {
            actor: h.guid,
            sourceUid: e.uniqueId,
            index: String(index),
            signature: key(r.hero, r.skill, r.skillIndex, r.behavior),
            randomIndex: null,
            randomUsed: false,
            directUsed: false,
            awaiting: null,
        }
    }
    function gain(p, spec) {
        mask |= spec.bit
        credited = Math.max(credited, Number(BigInt(p.index) & 0xffffffffn))
    }
    function element(e, previous) {
        if (!starbornCopyCandidate(e) && !(runtime ?? c.state.combat.starbornCopyRuntime)?.pending) return
        try {
            if (!initialize()) return
            if (starbornCopyCandidate(e)) {
                source(e)
                return
            }
            const p = runtime.pending,
                r = p && model.direct.get(p.signature)
            if (!p) return
            if (
                !r ||
                heroFor(p.actor)?.conf_id !== r.hero ||
                nativeExecutionIndex(p.index, c.id) === null ||
                nativeBuffCounter(p.sourceUid, c.id) === null ||
                typeof p.directUsed !== 'boolean' ||
                typeof p.randomUsed !== 'boolean' ||
                (p.randomIndex !== null && nativeExecutionIndex(p.randomIndex, c.id) === null)
            ) {
                diagnose('invalid-pending-copy')
                runtime.pending = null
                return
            }
            if (e.uniqueId === p.sourceUid && e.op === 2) {
                runtime.pending = null
                return
            }
            const cfg = e.buff?.cfg_id ?? previous?.buff?.cfg_id,
                spec = model.receivers.get(cfg),
                v = e.verify_info,
                b = e.buff,
                index = native(e)
            if (e.op === 1 && cfg === r.overflow) {
                if (
                    !p.randomUsed &&
                    roles(e, p.actor, p.actor) &&
                    b.from_params === r.skill &&
                    (b.skill_index ?? 0) === r.skillIndex &&
                    v?.source_type === 2 &&
                    String(v.source_id) === String(r.element) &&
                    v.related_index === p.index &&
                    index !== null &&
                    index > BigInt(p.index)
                ) {
                    p.randomIndex = String(index)
                    p.randomUsed = true
                }
                return
            }
            if (e.op === 3 && p.awaiting?.uid === e.uniqueId) {
                const a = p.awaiting
                p.awaiting = null
                if (
                    spec &&
                    e.tar_id === a.target &&
                    previous?.buff?.cfg_id === a.config &&
                    previous?.op !== 7 &&
                    uint(previous.buff.layer) &&
                    Math.min(previous.buff.layer, spec.maximum) === a.layer &&
                    uint(b?.layer) &&
                    Math.min(b.layer, spec.maximum) > a.layer
                )
                    gain(p, spec)
                return
            }
            if (
                ![1, 7].includes(e.op) ||
                !spec ||
                !container(e.tar_id) ||
                !roles(e, p.actor, e.tar_id) ||
                index === null ||
                index <= BigInt(p.index) ||
                b.layer !== r.amount ||
                v?.source_type !== 2 ||
                String(v.source_id) !== String(r.element)
            )
                return
            const direct =
                    !p.directUsed &&
                    b.from_params === r.skill &&
                    (b.skill_index ?? 0) === r.skillIndex &&
                    v.related_index === p.index,
                random =
                    p.randomIndex !== null &&
                    b.from_params === 0 &&
                    (b.skill_index ?? 0) === 0 &&
                    String(v.related_index ?? '0') === '0' &&
                    index > BigInt(p.randomIndex)
            if (!direct && !random) return
            if (direct) p.directUsed = true
            else p.randomIndex = null
            p.awaiting = null
            let receiver
            const duplicate = findEffect(c.state.combat, (row) => {
                if (
                    (row.uniqueId === e.uniqueId && e.op === 1) ||
                    row.op === 7 ||
                    row.tar_id !== e.tar_id ||
                    row.buff?.cfg_id !== cfg
                )
                    return false
                if (receiver) return true
                receiver = row
                return false
            })
            if (duplicate) {
                diagnose('ambiguous-copy-receiver')
                return
            }
            if (e.op === 1) {
                if (!previous && !receiver && b.layer <= spec.maximum) gain(p, spec)
                return
            }
            if (
                !receiver ||
                !uint(receiver.buff.layer) ||
                nativeBuffCounter(receiver.uniqueId, c.id) === null ||
                receiver.buff.executor_id !== e.tar_id ||
                !owned(receiver.buff.creator_id)
            )
                return
            p.awaiting = {
                uid: receiver.uniqueId,
                target: e.tar_id,
                config: cfg,
                layer: Math.min(receiver.buff.layer, spec.maximum),
            }
        } catch {
            diagnose('incomplete-copy-evidence')
        }
    }
    function finish() {
        if (runtime) {
            if (mask === model.maximumMask) runtime.pending = null
            c.state.combat.starbornCopyRuntime = runtime
        }
        if (!runtime || mask === saved.mask) return false
        markAchievementSource(c.state, 'starborn-copy')
        c.state.starbornCopyProgress = {
            ...saved,
            mask,
            revision: saved.revision + 1,
            noticeRevision:
                saved.noticeRevision +
                Number([...model.targets].some((target) => count(saved.mask) < target && count(mask) >= target)),
            nativeReceipt: { version: 1, connection: scope.connection, counter: credited },
        }
        return true
    }
    return { element, finish }
}
