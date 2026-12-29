import { petView } from './roster-draft.js'
import { parsePetGuid, isTemporaryPet } from './pet-guid.js'
import { recordCrisisTrigger } from './crisis-surprise.js'
import { markAchievementSource } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { temporaryPets, temporaryHeroes, activeFormationManager } from './trial-actors.js'
import policy from '../configs/pet-puzzle-progress-policy.json' with { type: 'json' }

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const warnings = new WeakMap()
function uuid(value) {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return null
    if (!['string', 'number', 'bigint'].includes(typeof value) || !/^\d+$/.test(String(value))) return null
    const n = BigInt(value)
    return n > 0n && n < 1n << 64n ? String(n) : null
}
ensure(
    policy.version === 1 &&
        policy.officiallyVerified === false &&
        policy.contextType === 1 &&
        policy.unit === 'first-accepted-explicit-kibo-puzzle-root-completion' &&
        policy.worlds.every(
            (r) =>
                [r.map, r.id, r.spawner, r.blueprint, r.attribute].every(positive) && [18, 161, 162].includes(r.type),
        ) &&
        policy.playables.every((r) => positive(r.id) && r.canReset === 0),
    'Invalid pet puzzle progress policy',
    ErrorCode.GameConfig,
)
const worlds = new Map(policy.worlds.map((r) => [`${r.map}:${r.id}`, r]))
const playables = new Map(policy.playables.map((r) => [r.id, r]))
// Existing accepted receipts survive a content migration. These historical
// identities cannot authorize a new completion or create an old world object.
ensure(
    (!(policy.historicalWorlds?.length || policy.historicalPlayables?.length) ||
        policy.historicalScope === 'accepted-fact-validation-only-never-new-awards-or-runtime-table-fallback') &&
        (policy.historicalWorlds ?? []).every((r) => [r.map, r.id, r.blueprint, r.attribute].every(positive)) &&
        (policy.historicalPlayables ?? []).every((r) => positive(r.id) && r.canReset === 0),
    'Invalid historical pet puzzle fact identities',
    ErrorCode.GameConfig,
)
const historicalWorlds = new Map()
for (const entry of policy.historicalWorlds ?? []) {
    const key = `${entry.map}:${entry.id}`
    if (!historicalWorlds.has(key)) historicalWorlds.set(key, [])
    historicalWorlds.get(key).push(entry)
}
const historicalPlayables = new Set((policy.historicalPlayables ?? []).map((r) => r.id))
ensure(
    worlds.size === policy.worlds.length && playables.size === policy.playables.length,
    'Duplicate pet puzzle progress origin',
    ErrorCode.GameConfig,
)

function elements(tables, configId) {
    if (!positive(configId)) return []
    const row = tables.find('pet', configId)
    if (!row) return []
    const values = String(row.element).split('|').map(Number)
    return values.length && values.every(positive) ? values : []
}
function diagnostic(c, reason) {
    let accounts = warnings.get(c.tables)
    if (!accounts) warnings.set(c.tables, (accounts = new Map()))
    const id = c.state.player?.basic_info?.id
    let seen = accounts.get(id)
    if (!seen) accounts.set(id, (seen = new Set()))
    if (seen.has(reason)) return
    seen.add(reason)
    console.warn(
        '[pet-puzzle-progress]',
        JSON.stringify({ accountId: id, reason, action: 'original-award-preserved-no-credit' }),
    )
}

// This identity boundary uses server-owned records, not a fabricated client
// Entity. It cannot prove that the renderer currently has a live PetEntity or
// repeat the client's local physical/element collision calculation.
export function petPuzzleContextActor(tables, state, context) {
    if (context?.ext_type !== policy.contextType || !positive(context.ext_uint32_1)) return null
    const id = uuid(context.ext_uint64_1)
    if (!id) return null
    const identity = parsePetGuid(id)
    const permanent = identity.type === 2 && identity.ownerId === state.player?.basic_info?.id
    const legacy = identity.type === 0 && BigInt(id) <= 0xffffffffn
    // Published GUIDs already have canonical decimal text. Still normalize
    // old numeric or padded rows so aliases cannot hide a duplicate.
    const matches = (guid) => (typeof guid === 'string' && guid[0] !== '0' ? guid === id : uuid(guid) === id)
    let pet
    if (permanent || legacy) {
        for (const candidate of petView(state) ?? []) {
            if (!matches(candidate.guid) || isTemporaryPet(candidate)) continue
            if (pet) return null
            pet = candidate
        }
    }
    let temporary = false
    for (const candidate of temporaryPets(state)) {
        if (!matches(candidate.guid)) continue
        if (pet) return null
        pet = candidate
        temporary = true
    }
    if (!pet) return null
    if (!elements(tables, pet.config_id).includes(context.ext_uint32_1)) return null
    if (temporary) {
        const owner = uuid(pet.hero_id)
        if (!owner) return null
        const manager = activeFormationManager(state)
        const group = manager?.groups?.find((g) => g.id === manager.cur_group)
        const heroes = [...(state.player.heros_info?.heros ?? []), ...temporaryHeroes(state)]
        if (
            !group?.heros?.some((s) => matches(s.pet_id) && uuid(s.hero_id) === owner) ||
            !heroes.some((hero) => uuid(hero.guid) === owner)
        )
            return null
    }
    return {
        petGuid: id,
        configId: pet.config_id,
        attribute: context.ext_uint32_1,
        scope: temporary ? 'registered-temporary' : 'owned',
    }
}

export function petPuzzleProgressFacts(tables, state) {
    const ledger = state.petPuzzleProgress
    if (ledger === undefined) return { version: 1, revision: 0, facts: {} }
    ensure(
        object(ledger) && ledger.version === 1 && uint(ledger.revision) && object(ledger.facts),
        'Malformed pet puzzle progress ledger',
        ErrorCode.GameConfig,
    )
    const entries = Object.entries(ledger.facts)
    ensure(ledger.revision === entries.length, 'Pet puzzle progress revision mismatch', ErrorCode.GameConfig)
    for (const [key, fact] of entries) {
        const world =
            fact?.kind === 'world' &&
            [
                worlds.get(`${fact.mapId}:${fact.objectId}`),
                ...(historicalWorlds.get(`${fact.mapId}:${fact.objectId}`) ?? []),
            ].find((r) => r && fact.blueprint === r.blueprint && fact.attribute === r.attribute)
        const playable =
            fact?.kind === 'playable' && (playables.has(fact.playId) || historicalPlayables.has(fact.playId))
        ensure(
            object(fact) &&
                uuid(fact.petGuid) === fact.petGuid &&
                positive(fact.configId) &&
                elements(tables, fact.configId).includes(fact.attribute) &&
                ['owned', 'registered-temporary'].includes(fact.scope) &&
                positive(fact.time) &&
                ((world &&
                    key === `world:${fact.mapId}:${fact.objectId}` &&
                    fact.blueprint === world.blueprint &&
                    fact.attribute === world.attribute) ||
                    (playable && key === `playable:${fact.playId}` && positive(fact.mapId))),
            'Malformed pet puzzle completion fact',
            ErrorCode.GameConfig,
        )
    }
    return ledger
}

function record(c, key, origin, context) {
    const ledger = petPuzzleProgressFacts(c.tables, c.state)
    if (ledger.facts[key]) return false
    const actor = petPuzzleContextActor(c.tables, c.state, context)
    if (!actor) {
        diagnostic(c, context ? 'unqualified-context' : 'missing-context')
        return false
    }
    ensure(
        positive(c.now) && ledger.revision < 0xffffffff,
        'Invalid pet puzzle completion clock/count',
        ErrorCode.GameConfig,
    )
    markAchievementSource(c.state, 'pet-puzzles')
    markAchievementSource(c.state, 'pet-puzzle-elements')
    c.state.petPuzzleProgress = {
        version: 1,
        revision: ledger.revision + 1,
        facts: { ...ledger.facts, [key]: { ...origin, ...actor, time: c.now } },
    }
    recordCrisisTrigger(c, 13110)
    return true
}

export function recordPetPuzzleWorldCompletion(c, row, spawner, before, current, context) {
    const entry = worlds.get(`${c.state.world.map_id}:${row.id}`)
    if (
        !entry ||
        entry.spawner !== spawner.id ||
        entry.type !== spawner.objectType ||
        entry.blueprint !== (row.blueprint || spawner.blueprint) ||
        row.initialCompleteState ||
        before.complete ||
        before.claimed ||
        current.complete !== true ||
        current.claims?.complete !== true
    )
        return false
    if (context && context.ext_uint32_1 !== entry.attribute) {
        petPuzzleProgressFacts(c.tables, c.state)
        diagnostic(c, 'world-attribute-mismatch')
        return false
    }
    return record(
        c,
        `world:${entry.map}:${entry.id}`,
        { kind: 'world', mapId: entry.map, objectId: entry.id, blueprint: entry.blueprint },
        context,
    )
}

export function recordPetPuzzlePlayableCompletion(c, row, finish, context) {
    if (
        !playables.has(row.id) ||
        row.canReset !== 0 ||
        finish.play_id !== row.id ||
        finish.map_id !== c.state.world.map_id
    )
        return false
    return record(c, `playable:${row.id}`, { kind: 'playable', mapId: finish.map_id, playId: row.id }, context)
}

export function petPuzzleProgressRule(tokens) {
    return tokens?.length === 4 && tokens[0] === 12048 && tokens[1] === 0 && tokens[2] === 0 && positive(tokens[3])
}
function acceptedPetPuzzleCount(tables, state, facts) {
    if (!facts.has('pet-puzzle-progress'))
        facts.set('pet-puzzle-progress', petPuzzleProgressFacts(tables, state).revision)
    return facts.get('pet-puzzle-progress')
}
export function petPuzzleProgressValue(tables, state, tokens, facts = new Map()) {
    if (!petPuzzleProgressRule(tokens)) return null
    return acceptedPetPuzzleCount(tables, state, facts)
}

export function petPuzzleElementRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === 12244 &&
        positive(tokens[1]) &&
        positive(tokens[2]) &&
        tables.find('common_condition', 12244)?.name === 'KiboPuzzleElement' &&
        !!tables.find('element_type', tokens[1])
    )
}
const elementFactsKey = Symbol('pet-puzzle-element-counts')
export function petPuzzleElementValue(tables, state, tokens, facts = new Map()) {
    if (!petPuzzleElementRule(tables, tokens)) return null
    let cache = facts.get(elementFactsKey)
    if (!cache) facts.set(elementFactsKey, (cache = new WeakMap()))
    const root = state.petPuzzleProgress ?? state
    if (!cache.has(root)) {
        const counts = new Map()
        // The accepted root already binds its actual puzzle element and actor.
        // Inventory, pet ownership and the overall puzzle count are not proof
        // of an elemental completion. Validate and scan once per observation,
        // including when a compound condition reads several element leaves.
        for (const entry of Object.values(petPuzzleProgressFacts(tables, state).facts))
            counts.set(entry.attribute, (counts.get(entry.attribute) ?? 0) + 1)
        cache.set(root, counts)
    }
    return cache.get(root).get(tokens[1]) ?? 0
}
// LOCAL interpretation of the four current "complete N pet puzzles" targets:
// use accepted lifetime roots. Whether official PetRiddingAdd starts counting
// after target activation is not recovered; do not invent a baseline or history.
export function petPuzzleJourneyProgressRule(tokens) {
    return tokens?.length === 4 && tokens[0] === 13110 && tokens[1] === 0 && tokens[2] === 0 && positive(tokens[3])
}
export function petPuzzleJourneyProgressValue(tables, state, tokens, facts = new Map()) {
    if (!petPuzzleJourneyProgressRule(tokens)) return null
    return acceptedPetPuzzleCount(tables, state, facts)
}
