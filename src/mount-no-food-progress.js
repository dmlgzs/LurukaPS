import { createHash } from 'node:crypto'
import policy from '../configs/mount-no-food-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'
import { parsePetGuid } from './pet-guid.js'
import { petModelEligibility } from './pet-model-eligibility.js'

const object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    positive = (v) => uint(v) && v > 0,
    scopes = new Map(),
    models = new WeakMap(),
    warned = new Set()
const enabled = () =>
    policy.version === 1 &&
    policy.enabled === true &&
    policy.approved === true &&
    policy.origin === 'LOCAL' &&
    policy.condition === 15083 &&
    policy.satiety === 'exact-zero' &&
    policy.clock === 'current-accepted-ride-online-server-seconds' &&
    policy.comparison === 'strictly-greater' &&
    policy.backfill === false
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[mount-no-food] ' + JSON.stringify({ reason, action: 'preserve-ride-skip-unproven-progress' }))
    } catch {}
}
function scope(token) {
    if (typeof token !== 'string' || !token) return null
    if (!scopes.has(token)) {
        if (scopes.size >= 64) scopes.delete(scopes.keys().next().value)
        scopes.set(token, createHash('sha256').update(token).digest('hex'))
    }
    return scopes.get(token)
}
function progress(state) {
    const value = state.mountNoFoodProgress,
        owner = state.player?.basic_info?.id
    if (value === undefined) return { version: 1, ownerId: owner, revision: 0, maxSeconds: 0 }
    if (
        !object(value) ||
        value.version !== 1 ||
        value.ownerId !== owner ||
        !uint(value.revision) ||
        !uint(value.maxSeconds) ||
        !positive(owner) ||
        (value.maxSeconds > 0 &&
            (!object(value.witness) ||
                !positive(value.witness.startedAt) ||
                !positive(value.witness.completedAt) ||
                value.witness.completedAt - value.witness.startedAt !== value.maxSeconds ||
                value.witness.seconds !== value.maxSeconds ||
                !positive(value.witness.mapId) ||
                !positive(value.witness.configId) ||
                typeof value.witness.mount !== 'string' ||
                !/^[1-9]\d{0,19}$/.test(value.witness.mount)))
    ) {
        diagnose('invalid-committed-progress')
        return null
    }
    try {
        if (value.maxSeconds > 0) {
            const id = parsePetGuid(value.witness.mount)
            if (value.revision === 0 || id.type !== 2 || id.ownerId !== owner || id.guid !== value.witness.mount)
                throw Error('unproven-witness-identity')
        }
    } catch {
        diagnose('invalid-committed-witness')
        return null
    }
    return value
}
export function mountNoFoodRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(positive) &&
        tokens[0] === 15083 &&
        tables.find('common_condition', 15083)?.name === 'MountWithNoFood' &&
        tables.find('common_condition', 15083)?.type === 0
    )
}
export function mountNoFoodValue(tables, state, tokens) {
    if (!mountNoFoodRule(tables, tokens)) return null
    const value = progress(state)
    // This condition is continuous, not a sum of short rides. Do not expose
    // an unfinished partial sum that could be retained by a generic counter.
    return value ? (value.maxSeconds > tokens[1] ? tokens[1] : 0) : null
}
function thresholds(tables) {
    if (!models.has(tables))
        models.set(
            tables,
            [
                ...new Set(
                    tables.get('achievement').flatMap((row) =>
                        finishConditionLeaves(row.finishCondition)
                            .filter((tokens) => mountNoFoodRule(tables, tokens))
                            .map((tokens) => tokens[1]),
                    ),
                ),
            ].sort((a, b) => a - b),
        )
    return models.get(tables)
}
function nextAt(tables, max, start) {
    const seconds = thresholds(tables).find((n) => n >= max)
    if (seconds === undefined) return null
    const at = start + seconds + 1
    return positive(at) ? at : null
}
function validRuntime(row) {
    return (
        object(row) &&
        row.version === 1 &&
        /^[a-f0-9]{64}$/.test(row.session) &&
        positive(row.mapId) &&
        positive(row.configId) &&
        positive(row.start) &&
        uint(row.petIndex) &&
        typeof row.mount === 'string' &&
        /^[1-9]\d{0,19}$/.test(row.mount) &&
        (row.nextAt === null || positive(row.nextAt))
    )
}
function rider(c, session, runtime) {
    const state = c.state,
        world = state.world,
        proof = world.mountActionLifecycle
    if (
        !positive(c.now) ||
        world.pause?.operate ||
        world.status !== 1 ||
        world.mount !== world.status_arg ||
        proof?.version !== 1 ||
        proof.phase !== 'riding' ||
        proof.session !== session ||
        proof.mount !== world.mount ||
        proof.map_id !== world.map_id
    )
        return null
    let index = runtime?.petIndex
    if (state.pets[index]?.guid !== world.mount) index = state.pets.findIndex((pet) => pet.guid === world.mount)
    const pet = state.pets[index]
    if (
        !pet ||
        pet.type !== 1 ||
        pet.trial ||
        pet.trail ||
        pet.is_trial ||
        pet.abyss ||
        pet.work_status ||
        pet.satiety_val !== 0 ||
        !c.tables.find('mount', pet.config_id) ||
        !positive(c.tables.find('pet_home_talent', pet.config_id)?.satietyScore) ||
        !petModelEligibility(c.tables, pet.config_id).eligible
    )
        return null
    const identity = parsePetGuid(pet.guid)
    if (identity.guid !== pet.guid || identity.type !== 2 || identity.ownerId !== state.player.basic_info.id)
        return null
    return { pet, index }
}
// Pre/post accepted ordinary requests and the existing tick own the draft.
// Root replacements keep deferred shared drafts safe on a later codec error.
export function observeMountNoFood(c) {
    if (!enabled()) return false
    const runtime = c.state.mountNoFoodRuntime
    if (!runtime && c.state.world.mountActionLifecycle?.phase !== 'riding') return false
    try {
        const saved = progress(c.state),
            session = scope(c.combatSessionId),
            live = validRuntime(runtime) && runtime.session === session,
            source = saved && session ? rider(c, session, live ? runtime : null) : null
        if (!saved || !source) {
            delete c.state.mountNoFoodRuntime
            return false
        }
        const same =
            live &&
            runtime.mount === source.pet.guid &&
            runtime.configId === source.pet.config_id &&
            runtime.mapId === c.state.world.map_id &&
            c.now >= runtime.start
        if (!same) {
            const at = nextAt(c.tables, saved.maxSeconds, c.now)
            if (at !== null)
                c.state.mountNoFoodRuntime = {
                    version: 1,
                    session,
                    mapId: c.state.world.map_id,
                    mount: source.pet.guid,
                    configId: source.pet.config_id,
                    start: c.now,
                    petIndex: source.index,
                    nextAt: at,
                }
            else delete c.state.mountNoFoodRuntime
            return false
        }
        if (runtime.nextAt === null || c.now < runtime.nextAt) return false
        const elapsed = c.now - runtime.start
        if (!uint(elapsed) || saved.revision === 0xffffffff) {
            diagnose('invalid-or-exhausted-time-source')
            delete c.state.mountNoFoodRuntime
            return false
        }
        const next = nextAt(c.tables, elapsed, runtime.start)
        c.state.mountNoFoodProgress = {
            ...saved,
            revision: saved.revision + 1,
            maxSeconds: Math.max(saved.maxSeconds, elapsed),
            witness: {
                mount: source.pet.guid,
                configId: source.pet.config_id,
                mapId: runtime.mapId,
                startedAt: runtime.start,
                completedAt: c.now,
                seconds: elapsed,
            },
        }
        c.state.mountNoFoodRuntime = { ...runtime, nextAt: next }
        return true
    } catch {
        diagnose('invalid-optional-ride-source')
        delete c.state.mountNoFoodRuntime
        return false
    }
}
export function mountNoFoodDue(state, now, token) {
    const row = state.mountNoFoodRuntime
    return enabled() && validRuntime(row) && row.session === scope(token) && row.nextAt !== null && now >= row.nextAt
}
export function mountNoFoodPersistence(options) {
    const previous = options.persistWhen
    return {
        ...options,
        persistWhen: (draft, base) =>
            (draft.mountNoFoodProgress?.revision ?? 0) !== (base.mountNoFoodProgress?.revision ?? 0) ||
            (previous ? previous(draft, base) : false),
    }
}
