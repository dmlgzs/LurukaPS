import { ErrorCode } from './error-codes.js'
import { randomInt } from 'node:crypto'
import { ensure } from './handlers/common.js'
import { constrainedEggPools } from './egg-pools.js'
import { readDraftField, readDraftBranch } from './dirty-rows.js'

// Imported bags can lack hatch flags while a queue or a building still owns the egg.
// Build this index only once for the current removal plan, never across transactions.
export function incubatingEggIds(state) {
    const home = readDraftBranch(state, 'home')
    const ids = new Set()
    for (const queue of Object.values(readDraftField(home, 'productionJobs') ?? {})) {
        for (const job of queue) if (job.eggGuid) ids.add(String(job.eggGuid))
    }
    for (const build of readDraftField(home, 'builds') ?? []) {
        for (const slot of build.hatch?.hatch_infos ?? []) if (slot.egg_guid) ids.add(String(slot.egg_guid))
        for (const slot of build.batch_hatch?.slots ?? []) if (slot.egg_guid) ids.add(String(slot.egg_guid))
    }
    return ids
}

const incubationFields = [
    'eggOutcomes',
    'eggGenerationSeeds',
    'eggGenerationVersions',
    'eggAffixProbabilityPlans',
    'eggAptitudePlans',
    'eggHatchConstraints',
]

// Only terminal removals discard sealed rolls. Cancelling an incubation
// leaves the egg in the bag, and payment/delivery receipts have their own lifetime.
export function removePetEggs(state, ids) {
    // Task instance IDs arrive as uint64 strings, bag and hatch IDs as uint32.
    const asText = typeof ids.values().next().value === 'string'
    state.petEggs = state.petEggs.filter((egg) => {
        if (!ids.has(asText ? String(egg.guid) : egg.guid)) return true
        state.nextEggGuid = Math.max(state.nextEggGuid ?? 1, Number(egg.guid) + 1)
        return false
    })
    for (const key of incubationFields) {
        const saved = readDraftField(state, key)
        if (!saved) continue
        for (const guid of ids) if (Object.hasOwn(saved, guid)) delete state[key][guid]
    }
    state.eggRevision = (state.eggRevision ?? 0) + 1
}

function weights(text) {
    return String(text || '')
        .split('|')
        .filter(Boolean)
        .map((token) => {
            const [id, weight, ...rest] = token.split('#').map(Number)
            ensure(
                !rest.length && Number.isInteger(id) && id >= 0 && Number.isInteger(weight) && weight > 0,
                'Invalid egg weight configuration',
                ErrorCode.GameConfig,
            )
            return { id, weight }
        })
}
function choose(list, rng) {
    const total = list.reduce((n, x) => n + x.weight, 0)
    ensure(Number.isSafeInteger(total) && total > 0 && total < 2 ** 48, 'Invalid egg weight sum', ErrorCode.GameConfig)
    let draw = rng(total)
    ensure(Number.isInteger(draw) && draw >= 0 && draw < total, 'Random source out of range')
    for (const x of list) {
        if (draw < x.weight) return x.id
        draw -= x.weight
    }
    throw Error('Random source out of range')
}
export function eggRewardDefinition(tables, id, constraints = undefined) {
    const config = tables.find('pet_egg', id)
    ensure(config, 'Unknown pet egg', ErrorCode.EggConfNotExist)
    if (constraints) constrainedEggPools(tables, id, constraints)
    const quantities = weights(config.affixquantityweight),
        pool = weights(config.affixweight)
    ensure(quantities.length > 0, 'Missing egg affix count config', ErrorCode.GameConfig)
    for (const entries of [quantities, pool]) {
        const total = entries.reduce((sum, entry) => sum + entry.weight, 0)
        ensure(
            Number.isSafeInteger(total) && total < 2 ** 48 && (!entries.length || total > 0),
            'Invalid egg weight sum',
            ErrorCode.GameConfig,
        )
    }
    ensure(new Set(pool.map((x) => x.id)).size === pool.length, 'Duplicate egg affix definition', ErrorCode.GameConfig)
    const groups = new Set()
    for (const entry of pool) {
        const row = tables.find('egg_affix', entry.id)
        ensure(row, 'Missing egg affix', ErrorCode.GameConfig)
        groups.add(row.mutexgroup ? `group:${row.mutexgroup}` : `affix:${entry.id}`)
    }
    ensure(
        quantities.every((x) => x.id <= groups.size),
        'Unsatisfiable egg affix pool',
        ErrorCode.GameConfig,
    )
    return { config, quantities, pool }
}
export function eggBagSpace(tables, state) {
    const limit = Number(tables.get('game').find((r) => r.title === 'PET_EGG_LIMITS')?.value)
    ensure(Number.isSafeInteger(limit) && limit > 0, 'Invalid egg capacity', ErrorCode.GameConfig)
    return Math.max(0, limit - (readDraftField(state, 'petEggs')?.length ?? 0))
}
// A 6111 receipt outlives the egg and is keyed by building and egg, while
// pending ranch eggs arrive with their own IDs. Reconcile once per grant
// batch. Payment history is unbounded and is keyed by product, not by egg.
function nextEggGuid(state, checkedBags) {
    let next = state.nextEggGuid ?? 1
    ensure(Number.isSafeInteger(next) && next >= 0, 'Invalid egg GUID cursor', ErrorCode.GameConfig)
    next = Math.max(1, next)
    if (checkedBags?.has(state.petEggs)) return next
    for (const egg of state.petEggs) next = Math.max(next, Number(egg.guid) + 1)
    const receipts = readDraftField(state, 'hatchReceipts')
    if (receipts)
        for (const receipt of Object.values(receipts)) {
            if (Number.isSafeInteger(receipt?.eggGuid)) next = Math.max(next, receipt.eggGuid + 1)
        }
    const ranches = readDraftField(readDraftBranch(state, 'home'), 'ranches')
    if (ranches)
        for (const ranch of Object.values(ranches))
            for (const egg of ranch.eggs ?? []) next = Math.max(next, Number(egg.guid) + 1)
    return next
}

function stockPools(pool, batches, count) {
    ensure(Array.isArray(batches), 'Invalid egg affix batches', ErrorCode.GameConfig)
    const pools = new Array(count)
    let cursor = 0
    for (const { from, end, delta } of batches) {
        ensure(
            Number.isSafeInteger(from) &&
                Number.isSafeInteger(end) &&
                cursor <= from &&
                from < end &&
                end <= count &&
                delta &&
                typeof delta === 'object',
            'Invalid egg affix range',
            ErrorCode.GameConfig,
        )
        const adjusted = pool.map(({ id, weight }) => {
            const value = weight + (delta[id] ?? 0)
            ensure(Number.isSafeInteger(value) && value >= 0, 'Invalid adjusted egg weight', ErrorCode.GameConfig)
            return { id, weight: value }
        })
        ensure(
            Object.keys(delta).every((id) => pool.some((row) => String(row.id) === id)),
            'Unknown feeding egg affix',
            ErrorCode.GameConfig,
        )
        pools.fill(
            adjusted.filter((row) => row.weight > 0),
            from,
            end,
        )
        cursor = end
    }
    return pools
}

export function createEggs(
    tables,
    state,
    id,
    count,
    rng = randomInt,
    constraints = undefined,
    checkedBags,
    eggAffixBatches,
) {
    const { quantities, pool } = eggRewardDefinition(tables, id, constraints)
    ensure(Number.isSafeInteger(count) && count > 0, 'Invalid egg quantity')
    ensure(count <= eggBagSpace(tables, state), 'Pet egg bag is full', ErrorCode.PetEggBagFull)
    state.petEggs ??= []
    let next = nextEggGuid(state, checkedBags)
    ensure(
        Number.isSafeInteger(next) && next + count - 1 <= 0xffffffff,
        'Egg GUID space exhausted',
        ErrorCode.GameConfig,
    )
    const stored = eggAffixBatches ? stockPools(pool, eggAffixBatches, count) : undefined
    const eggs = []
    for (let i = 0; i < count; i++) {
        const wanted = choose(quantities, rng),
            selected = [],
            groups = new Set()
        let available = (stored?.[i] ?? pool).slice()
        for (let j = 0; j < wanted; j++) {
            available = available.filter((x) => {
                const cfg = tables.find('egg_affix', x.id)
                ensure(cfg, 'Missing egg affix', ErrorCode.GameConfig)
                return !selected.includes(x.id) && (!cfg.mutexgroup || !groups.has(cfg.mutexgroup))
            })
            ensure(available.length > 0, 'Unsatisfiable egg affix pool', ErrorCode.GameConfig)
            const affix = choose(available, rng)
            selected.push(affix)
            const group = tables.find('egg_affix', affix).mutexgroup
            if (group) groups.add(group)
        }
        eggs.push({ guid: next++, configid: id, hatch_state: 0, lock_state: false, egg_affix: selected })
        if (constraints) (state.eggHatchConstraints ??= {})[eggs.at(-1).guid] = { ...constraints }
    }
    state.petEggs.push(...eggs)
    state.nextEggGuid = next
    checkedBags?.add(state.petEggs)
    state.eggRevision = (state.eggRevision || 0) + 1
    return eggs
}

// Earlier local seeds used UI PetEggState.Idle (1), but wire PEHS_NORMAL is 0.
// Preserve records associated with a hatch building; their queue state is meaningful.
export function upgradeEggState(state) {
    if ((state.eggSchemaVersion || 0) >= 2) return
    let changed = false
    for (const egg of state.petEggs || [])
        if (egg.hatch_state === 1 && !egg.hatch_build_guid) {
            egg.hatch_state = 0
            changed = true
        }
    if (changed) state.eggRevision = (state.eggRevision || 0) + 1
    state.eggSchemaVersion = 2
}
