import policy from '../configs/morwyn-consume-policy.json' with { type: 'json' }
import signatures from '../configs/morwyn-consume-sources.json' with { type: 'json' }
import { observeArtifactSources } from './source-diagnostics.js'
import { findEffect } from './damage-journal.js'
import { playerDamageSourceMatcher } from './damage-owner.js'
import { nativeExecutionIndex, nativeExecutionReceiptCounter } from './native-execution-identity.js'
import { nativeBuffCounter } from './native-buff-identity.js'
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroPublishedSkills } from './battle.js'
import { finishConditionLeaves } from './finish-condition-engine.js'
import { markAchievementSource } from './dirty-rows.js'
import { advanceNativeCountWindow } from './native-count-window.js'

observeArtifactSources('morwyn-consume-sources', signatures.sources)
const maximum = 0xffffffffffffffffn,
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    safe = (n) => Number.isSafeInteger(n) && n >= 0,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    time = (v) => typeof v === 'string' && /^[1-9]\d{0,19}$/.test(v) && BigInt(v) <= maximum,
    profiles = Array.isArray(signatures.direct) ? signatures.direct : [],
    sourceIds = new Set(profiles.map((row) => row.elementId)),
    models = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[morwyn-consume] ' + JSON.stringify({ reason, action: 'preserve-elements-skip-unproven-statistic' }),
        )
    } catch {}
}
const profileKey = (id, skill, index, behavior) => `${id}:${skill}:${index}:${behavior}`
function syntax(tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 16052 &&
        tokens[1] > 0 &&
        tokens[1] <= policy.maxDurationSeconds &&
        tokens[2] > 0 &&
        tokens[2] <= policy.maxSamples
    )
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    let result = null
    try {
        if (
            policy.version !== 1 ||
            !policy.enabled ||
            policy.origin !== 'LOCAL' ||
            policy.officiallyVerified !== false ||
            policy.condition !== 16052 ||
            policy.conditionName !== 'MorwynUseBuff' ||
            policy.heroId !== 109001 ||
            policy.resourceId !== 250 ||
            policy.childId !== 407 ||
            policy.source !== 'qualified-parent-linked-immune-child-and-canonical-pool-debit' ||
            policy.clock !== 'accepted-native-now-millisecond' ||
            policy.boundary !== 'inclusive' ||
            !uint(policy.maxSamples) ||
            !policy.maxSamples ||
            policy.maxSamples > 4096 ||
            !uint(policy.maxDurationSeconds) ||
            !policy.maxDurationSeconds ||
            signatures.format !== 1 ||
            signatures.heroId !== policy.heroId ||
            signatures.resourceId !== 250 ||
            signatures.model !== 'direct-hit-confirmed-consume-pack-source' ||
            !profiles.length ||
            tables.find('common_condition', 16052)?.name !== policy.conditionName ||
            tables.find('common_condition', 16052)?.type !== 0 ||
            tables.find('hero', policy.heroId)?.isUsable !== 1
        )
            throw Error('current consumption model')
        const direct = new Map(),
            windows = new Map()
        for (const row of profiles) {
            const key = profileKey(row.elementId, row.skillId, row.wireSkillIndex, row.behaviorId)
            if (
                !uint(row.elementId) ||
                !row.elementId ||
                !tables.find('skill', row.skillId) ||
                !uint(row.wireSkillIndex) ||
                !Number.isInteger(row.behaviorId) ||
                row.behaviorId < -0x80000000 ||
                row.behaviorId > 0x7fffffff ||
                row.consume !== true ||
                String(row.resourceIds) !== '250' ||
                !uint(row.maximum) ||
                !row.maximum ||
                direct.has(key)
            )
                throw Error('current consumption signature')
            direct.set(key, row)
        }
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition)) {
                if (!syntax(tokens)) continue
                if (!windows.has(tokens[1])) windows.set(tokens[1], new Set())
                windows.get(tokens[1]).add(tokens[2])
            }
        if (!windows.size) throw Error('current consumption targets')
        result = {
            direct,
            windows,
            capacity: Math.max(...[...windows.values()].flatMap((v) => [...v])),
            maxMillis: BigInt(Math.max(...windows.keys())) * 1000n,
        }
    } catch {
        diagnose('current-consumption-source-unavailable')
    }
    models.set(tables, result)
    return result
}
function progress(state) {
    const row = state.morwynConsumeProgress
    if (row === undefined)
        return {
            version: 1,
            ownerId: state.player.basic_info.id,
            revision: 0,
            noticeRevision: 0,
            best: {},
            samples: [],
        }
    try {
        if (
            !object(row) ||
            row.version !== 1 ||
            row.ownerId !== state.player.basic_info.id ||
            !safe(row.revision) ||
            !safe(row.noticeRevision) ||
            row.noticeRevision > row.revision ||
            !object(row.best) ||
            Object.keys(row.best).length > policy.maxDurationSeconds ||
            !Object.entries(row.best).every(
                ([k, v]) =>
                    /^[1-9]\d*$/.test(k) && Number(k) <= policy.maxDurationSeconds && uint(v) && v <= policy.maxSamples,
            ) ||
            !Array.isArray(row.samples) ||
            !row.samples.length ||
            row.samples.length > policy.maxSamples ||
            !row.samples.every((v, i) => time(v) && (!i || BigInt(v) >= BigInt(row.samples[i - 1]))) ||
            !time(row.lastTime) ||
            row.samples.at(-1) !== row.lastTime ||
            !sameBulletSourceScope(row.scope, row.scope)
        )
            throw Error('window ledger')
        return row
    } catch {
        diagnose('invalid-consumption-window')
        return null
    }
}
export function morwynConsumeRule(tables, tokens) {
    const config = syntax(tokens) && model(tables)
    return !!config && config.windows.has(tokens[1]) && tokens[2] <= Math.max(...config.windows.get(tokens[1]))
}
export function morwynConsumeValue(tables, state, tokens) {
    if (!morwynConsumeRule(tables, tokens)) return null
    const row = progress(state)
    return row ? (row.best[tokens[1]] ?? 0) : null
}
export const morwynConsumeCandidate = (e) => e.op === 1 && sourceIds.has(e.buff?.cfg_id)
export function clearMorwynConsumeSource(c, request) {
    const old = c.state.combat?.morwynConsumeRuntime,
        index = nativeExecutionIndex(request?.verify_info?.battle_index, c.id)
    if (old?.pending && index !== null && Number(index & 0xffffffffn) > old.lastSeen)
        c.state.combat.morwynConsumeRuntime = { ...old, pending: null }
}
export function morwynConsumeObserver(c) {
    let runtime,
        config,
        scope,
        saved,
        window,
        heroes,
        published,
        changed = false,
        bestChanged = false,
        crossed = false,
        credited = 0
    const owned = playerDamageSourceMatcher(c.state)
    function initialize() {
        if (runtime) return true
        if (
            c.state.sharedTeamRun ||
            c.state.combat?.npcDuel ||
            !(config = model(c.tables)) ||
            !(saved = progress(c.state)) ||
            saved.revision === Number.MAX_SAFE_INTEGER ||
            [...config.windows].every(([s, targets]) => (saved.best[s] ?? 0) >= Math.max(...targets))
        )
            return false
        scope = currentBulletSourceScope(c)
        const old = c.state.combat.morwynConsumeRuntime,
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
            diagnose('invalid-consumption-runtime')
            return false
        }
        const sameConnection = old?.scope.connection === scope.connection
        runtime = {
            version: 1,
            scope,
            lastSeen: Math.max(receipt, sameConnection ? old.lastSeen : 0),
            pending:
                sameConnection && sameBulletSourceScope(old.scope, scope) && old.pending ? { ...old.pending } : null,
        }
        window = saved
        return true
    }
    function eligible(actor) {
        if (!heroes) {
            const manager = activeFormationManager(c.state),
                group = manager?.groups.find((g) => g.id === manager.cur_group),
                ids = new Set(group?.heros.map((row) => row.hero_id) ?? [])
            heroes = new Map()
            for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero)
            published = new Map()
        }
        const hero = heroes.get(actor)
        return hero?.conf_id === policy.heroId ? hero : null
    }
    function canonicalPool() {
        let selected
        const duplicate = findEffect(c.state.combat, (row) => {
            const b = row?.buff,
                id = String(row?.tar_id ?? '0')
            if (
                row?.op === 7 ||
                b?.cfg_id !== 250 ||
                !uint(b.layer) ||
                !b.layer ||
                !/^[1-9]\d{0,19}$/.test(id) ||
                BigInt(id) > maximum ||
                BigInt(id) >> 56n !== 24n ||
                (BigInt(id) & 0xffffffffn) !== BigInt(c.id) ||
                b.executor_id !== id ||
                nativeBuffCounter(row.uniqueId, c.id) === null ||
                !owned(b.creator_id)
            )
                return false
            if (selected) return true
            selected = row
            return false
        })
        if (duplicate) diagnose('ambiguous-canonical-resource-pool')
        return duplicate ? null : selected
    }
    function source(e) {
        const b = e.buff,
            v = e.verify_info,
            hero = eligible(e.tar_id),
            index = nativeExecutionIndex(v?.battle_index, c.id),
            related = nativeExecutionIndex(v?.related_index, c.id)
        if (index !== null && Number(index & 0xffffffffn) <= runtime.lastSeen) return
        runtime.pending = null
        if (
            !hero ||
            b.attacker_id !== hero.guid ||
            b.executor_id !== hero.guid ||
            b.source_id !== hero.guid ||
            b.creator_id !== hero.guid ||
            b.from_type !== 1 ||
            v?.source_type !== 1 ||
            index === null ||
            related === null ||
            related >= index ||
            nativeBuffCounter(e.uniqueId, c.id) === null ||
            !time(v.op_time) ||
            BigInt(v.op_time) < BigInt(c.state.combat.runtimeActivatedAtMs ?? '0')
        )
            return
        const signatureKey = profileKey(b.cfg_id, b.from_params, b.skill_index ?? 0, String(v.source_id)),
            definition = config.direct.get(signatureKey)
        if (!definition) {
            diagnose('unproven-consumption-behavior')
            return
        }
        if (!published.has(hero.guid))
            published.set(hero.guid, new Set(heroPublishedSkills(c.tables, c.state, hero).map((r) => r.skill_id)))
        if (!published.get(hero.guid).has(b.from_params)) return
        runtime.lastSeen = Number(index & 0xffffffffn)
        const pool = canonicalPool()
        if (!pool) return
        runtime.pending = {
            actor: hero.guid,
            sourceUid: e.uniqueId,
            index: String(index),
            time: v.op_time,
            config: b.cfg_id,
            skill: b.from_params,
            playerIndex: b.skill_index ?? 0,
            maximum: definition.maximum,
            signatureKey,
            poolUid: pool.uniqueId,
            poolTarget: pool.tar_id,
            layer: pool.buff.layer,
            armed: false,
        }
    }
    function pendingValid(p) {
        const signature = object(p) && typeof p.signatureKey === 'string' && config.direct.get(p.signatureKey)
        return (
            !!signature &&
            signature.elementId === p.config &&
            signature.skillId === p.skill &&
            signature.wireSkillIndex === p.playerIndex &&
            signature.maximum === p.maximum &&
            !!eligible(p.actor) &&
            nativeExecutionIndex(p.index, c.id) !== null &&
            time(p.time) &&
            nativeBuffCounter(p.sourceUid, c.id) !== null &&
            nativeBuffCounter(p.poolUid, c.id) !== null &&
            typeof p.poolTarget === 'string' &&
            /^[1-9]\d{0,19}$/.test(p.poolTarget) &&
            BigInt(p.poolTarget) <= maximum &&
            BigInt(p.poolTarget) >> 56n === 24n &&
            (BigInt(p.poolTarget) & 0xffffffffn) === BigInt(c.id) &&
            uint(p.layer) &&
            p.layer > 0 &&
            uint(p.maximum) &&
            p.maximum > 0 &&
            uint(p.config) &&
            sourceIds.has(p.config) &&
            uint(p.skill) &&
            uint(p.playerIndex) &&
            typeof p.armed === 'boolean'
        )
    }
    function element(e, previous) {
        if (!morwynConsumeCandidate(e) && !(runtime ?? c.state.combat.morwynConsumeRuntime)?.pending) return
        try {
            if (!initialize()) return
            if (morwynConsumeCandidate(e)) {
                source(e)
                return
            }
            const p = runtime.pending
            if (!p) return
            if (!pendingValid(p)) {
                diagnose('invalid-pending-consumption')
                runtime.pending = null
                return
            }
            const cfg = e.buff?.cfg_id ?? previous?.buff?.cfg_id
            if (cfg === 407 && e.op === 1) {
                const b = e.buff,
                    v = e.verify_info,
                    index = nativeExecutionIndex(v?.battle_index, c.id)
                if (
                    e.tar_id !== p.actor ||
                    b.attacker_id !== p.actor ||
                    b.executor_id !== p.actor ||
                    b.source_id !== p.actor ||
                    b.creator_id !== p.actor ||
                    b.from_type !== 1 ||
                    b.from_params !== p.skill ||
                    (b.skill_index ?? 0) !== p.playerIndex ||
                    v?.source_type !== 2 ||
                    String(v.source_id) !== String(p.config) ||
                    v.related_index !== p.index ||
                    index === null ||
                    index <= BigInt(p.index) ||
                    nativeBuffCounter(e.uniqueId, c.id) === null ||
                    !time(v.op_time) ||
                    BigInt(v.op_time) < BigInt(p.time)
                ) {
                    runtime.pending = null
                    return
                }
                runtime.pending = { ...p, armed: true, time: v.op_time }
                return
            }
            if (e.uniqueId === p.sourceUid && e.op === 2) {
                runtime.pending = null
                return
            }
            if (e.uniqueId !== p.poolUid) return
            runtime.pending = null
            const layer = e.buff?.layer ?? 0,
                delta = p.layer - layer
            if (
                e.op !== 3 ||
                !p.armed ||
                e.tar_id !== p.poolTarget ||
                previous?.buff?.cfg_id !== 250 ||
                previous.buff.layer !== p.layer ||
                !uint(layer) ||
                delta <= 0 ||
                delta > p.maximum
            )
                return
            const stamp = BigInt(p.time),
                same = window.scope !== undefined && sameBulletSourceScope(window.scope, scope)
            if (same && stamp < BigInt(window.lastTime)) {
                diagnose('backward-consumption-time')
                return
            }
            const next = advanceNativeCountWindow(
                { ...config, samples: same ? window.samples : [], best: window.best },
                stamp,
                delta,
            )
            window = { ...window, scope, samples: next.samples, best: next.best, lastTime: p.time }
            changed = true
            bestChanged ||= next.changed
            crossed ||= next.notify
            credited = Math.max(credited, Number(BigInt(p.index) & 0xffffffffn))
        } catch {
            diagnose('incomplete-consumption-evidence')
        }
    }
    function finish() {
        if (runtime) c.state.combat.morwynConsumeRuntime = runtime
        if (!changed) return false
        markAchievementSource(c.state, 'morwyn-consume')
        c.state.morwynConsumeProgress = {
            ...window,
            revision: saved.revision + 1,
            noticeRevision: saved.noticeRevision + Number(crossed),
            nativeReceipt: { version: 1, connection: scope.connection, counter: credited },
        }
        return bestChanged
    }
    return { element, finish }
}
