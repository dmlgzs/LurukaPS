import { createHash, randomInt } from 'node:crypto'
import { ensure, GameError } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { cropGrowth } from './crop-rewards.js'
import policy from '../configs/dna-fruit-tree-policy.json' with { type: 'json' }
import {
    fruitTreeStarsEnabled,
    initializeFruitTreeStars,
    recordFruitTreeHarvest,
    fruitTreeStarsRevision,
} from './fruit-tree-stars.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const positive = (v) => uint(v) && v > 0
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const catalogs = new WeakMap(),
    homeMaps = new WeakMap(),
    warnings = new Set()
function warn(reason, seed) {
    const key = reason + ':' + seed
    if (warnings.has(key)) return
    warnings.add(key)
    console.warn('[dna-fruit-tree] ' + JSON.stringify({ reason, seed, action: 'preserve-unproven-root' }))
}
function enabled() {
    ensure(
        policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.approved === true &&
            policy.officiallyVerified === false &&
            policy.enabled === true &&
            policy.quality === 'gold-first-purple-second-blue-remainder' &&
            policy.gold === 'table-base-failure-uniform-closed-increment-cap' &&
            policy.purple === 'table-list-reset-at-purple-or-gold' &&
            policy.counterScope === 'owner-and-seed' &&
            policy.generation === 'first-observed-ready-deadline-guid-order' &&
            policy.entropy === 'accepted-plant-root-cycle' &&
            policy.cancel === 'table-refund-no-generated-quality-credit-refund' &&
            policy.starUpgrade === fruitTreeStarsEnabled &&
            !policy.waterPenalty &&
            !policy.additionalYield,
        'DNA fruit tree policy is unavailable',
        ErrorCode.FunctionClosed,
    )
}
export function dnaTreeDefinition(tables, seed) {
    enabled()
    ensure(seed?.harvestType === 3, 'Not a DNA fruit tree', ErrorCode.FunctionClosed)
    let cache = catalogs.get(tables)
    if (!cache) catalogs.set(tables, (cache = new Map()))
    if (cache.has(seed.id)) return cache.get(seed.id)
    const tree = tables.find('home_dnatree', seed.id),
        times = cropGrowth(seed),
        water = String(seed.needWaterCycle).split('|').map(Number),
        gold = String(tree?.harvestGold).split('|').map(Number),
        purple = String(tree?.harvestPurple).split('|').map(Number)
    ensure(
        tree?.treeType === 1 &&
            tree.num === 1 &&
            positive(tree.poolID) &&
            positive(times.grow) &&
            positive(times.pre) &&
            water.length === 2 &&
            water.every(positive) &&
            water[1] === seed.needWater &&
            gold.length === 4 &&
            gold.every(uint) &&
            gold[0] > 0 &&
            gold[1] <= gold[2] &&
            gold[0] <= gold[3] &&
            gold[3] <= 10000 &&
            purple.length > 0 &&
            purple.every((v, i) => positive(v) && v <= 10000 && (!i || v >= purple[i - 1])) &&
            tree.harvestOthers === '0|0|10000',
        'Unsupported DNA fruit tree definition',
        ErrorCode.FunctionClosed,
    )
    const genes = new Map(tables.get('pet_dna').map((r) => [r.id, r])),
        fruitByGene = new Map(),
        grades = { 3: [], 4: [], 5: [] },
        byItem = new Map()
    for (const fruit of tables.get('pet_feed_item').filter((r) => r.type === 3)) {
        if (!fruitByGene.has(fruit.dnaParam)) fruitByGene.set(fruit.dnaParam, [])
        fruitByGene.get(fruit.dnaParam).push(fruit)
    }
    for (const row of tables.get('pet_dnapool')) {
        if (row.dnaGroup !== tree.poolID || row.talentDnaType !== 2) continue
        const gene = genes.get(row.dna),
            fruits = fruitByGene.get(row.dna) ?? []
        ensure(gene, 'DNA tree pool gene is unavailable', ErrorCode.GeneConfIsNull)
        if (![3, 4, 5].includes(gene.rarity)) {
            ensure(!fruits.length, 'DNA tree has a new unsupported fruit quality', ErrorCode.FunctionClosed)
            continue
        }
        ensure(
            fruits.length === 1 && positive(row.weight),
            'DNA tree fruit mapping is unavailable or ambiguous',
            ErrorCode.GameConfig,
        )
        const fruit = fruits[0],
            common = tables.find('common_item', fruit.id),
            visual = tables.find('home_drop', fruit.homedropId)
        ensure(
            common?.type === 322 &&
                positive(visual?.id) &&
                typeof visual.dropPath === 'string' &&
                visual.dropPath.length,
            'DNA fruit item or visual definition is unavailable',
            ErrorCode.GameConfig,
        )
        const entry = {
            row_id: row.id,
            dna_id: row.dna,
            rarity: gene.rarity,
            weight: row.weight,
            itemid: fruit.id,
            drop_id: visual.id,
        }
        grades[gene.rarity].push(entry)
        byItem.set(fruit.id, entry)
    }
    ensure(
        Object.values(grades).every((r) => r.length && positive(r.reduce((n, e) => n + e.weight, 0))),
        'DNA tree quality pool is empty',
        ErrorCode.GameConfig,
    )
    const value = { times, water, gold, purple, grades, byItem, fingerprint: hash([seed, tree, grades]) }
    cache.set(seed.id, value)
    return value
}
function ledger(state, create = false) {
    if (state.home.dnaTrees === undefined && create)
        state.home.dnaTrees = { version: 1, owner_id: state.player.basic_info.id, revision: 0, roots: {}, counters: {} }
    const value = state.home.dnaTrees
    if (value === undefined) return null
    ensure(value?.version === 1, 'DNA tree ledger version is unsupported', ErrorCode.FunctionClosed)
    ensure(
        value.owner_id === state.player.basic_info.id && object(value.roots) && object(value.counters),
        'DNA tree ledger ownership or shape is damaged',
        ErrorCode.GameConfig,
    )
    return value
}
function marker(state, build) {
    const r = ledger(state)?.roots[build.guid]
    ensure(
        r?.version === 1 &&
            r.seed_id === build.crop_info.seed_id &&
            uint(r.cycle) &&
            (r.cycle_seed_id === undefined || (positive(r.cycle_seed_id) && r.cycle > 0)) &&
            uint(r.entropy) &&
            uint(r.ready) &&
            uint(r.water_at),
        'DNA tree root lifecycle is unavailable',
        ErrorCode.GameConfig,
    )
    ensure(!r.suspended, 'DNA tree root requires source review', ErrorCode.FunctionClosed)
    return r
}
function schedule(state) {
    const root = ledger(state),
        live = new Set(state.home.builds.map((b) => b.guid)),
        entries = []
    for (const [key, r] of Object.entries(root?.roots ?? {})) {
        if (!object(r)) {
            warn('DNA tree lifecycle record is damaged', key)
            continue
        }
        if (r.version !== 1 || r.suspended || !r.ready || !live.has(Number(key))) continue
        const at = r.generated ? 0 : Math.min(r.ready, r.water_at || r.ready)
        if (at) entries.push({ guid: Number(key), seed_id: r.seed_id, cycle: r.cycle, at, ready: r.ready })
    }
    entries.sort((a, b) => a.at - b.at || a.guid - b.guid)
    state.home.dnaTreeSchedule = { version: 1, next_at: entries[0]?.at ?? 0, entries }
}
export function initializeDnaTree(tables, state, build, rng = randomInt) {
    dnaTreeDefinition(tables, tables.find('home_seeds', build.crop_info.seed_id))
    const entropy = rng(0x100000000)
    ensure(uint(entropy), 'Invalid DNA tree planting entropy', ErrorCode.InvalidLogic)
    ledger(state, true).roots[build.guid] = {
        version: 1,
        seed_id: build.crop_info.seed_id,
        cycle: 0,
        entropy,
        ready: 0,
        water_at: 0,
    }
    delete state.home.cropOutcomes?.[build.guid]
    delete build.crop_info.dna_fruit_drop_result
    initializeFruitTreeStars(tables, state, build, true)
    schedule(state)
}
function randomFor(state, build, r) {
    let serial = 0
    return (max) => {
        ensure(positive(max), 'Invalid DNA tree draw bound', ErrorCode.GameConfig)
        const limit = Math.floor(0x100000000 / max) * max
        for (;;) {
            const bytes = createHash('sha256')
                .update(
                    JSON.stringify([
                        'dna-tree-v1',
                        state.player.basic_info.id,
                        build.guid,
                        r.seed_id,
                        r.cycle,
                        r.entropy,
                        serial++,
                    ]),
                )
                .digest()
            const value = bytes.readUInt32LE(0)
            if (value < limit) return value % max
        }
    }
}
export function planDnaFruit(definition, previous, random) {
    const g = definition.gold,
        rng = (max) => {
            const value = random(max)
            ensure(uint(value) && value < max, 'Invalid DNA tree random result', ErrorCode.InvalidLogic)
            return value
        }
    ensure(
        previous === undefined ||
            (object(previous) &&
                previous.version === 1 &&
                uint(previous.gold) &&
                previous.gold <= 10000 &&
                uint(previous.purple)),
        'DNA tree quality counter is damaged',
        ErrorCode.GameConfig,
    )
    const gold = Math.max(g[0], Math.min(g[3], previous?.gold ?? g[0])),
        index = Math.min(previous?.purple ?? 0, definition.purple.length - 1)
    const rarity = rng(10000) < gold ? 5 : rng(10000) < definition.purple[index] ? 4 : 3
    const rows = definition.grades[rarity],
        total = rows.reduce((n, e) => n + e.weight, 0)
    let pick = rng(total)
    const choice = rows.find((e) => (pick -= e.weight) < 0)
    const next = {
        version: 1,
        gold: rarity === 5 ? g[0] : Math.min(g[3], gold + g[1] + (g[2] > g[1] ? rng(g[2] - g[1] + 1) : 0)),
        purple: rarity >= 4 ? 0 : Math.min(index + 1, definition.purple.length - 1),
    }
    return { choice, next, before: { gold, purple: index }, rarity }
}
function generate(state, build, r, definition) {
    const root = ledger(state)
    ensure(uint((root.revision ?? 0) + 1), 'DNA tree generation revision overflow', ErrorCode.GameConfig)
    const { choice, next, before, rarity } = planDnaFruit(
        definition,
        root.counters[r.seed_id],
        randomFor(state, build, r),
    )
    root.counters = { ...root.counters, [r.seed_id]: next }
    root.revision = (root.revision ?? 0) + 1
    return {
        version: 1,
        basis: 'matured-local-policy',
        fingerprint: definition.fingerprint,
        rarity,
        dna_id: choice.dna_id,
        before,
        after: next,
        rewards: [{ itemtype: 3, itemid: choice.itemid, itemnum: 1 }],
        drop_ids: [choice.drop_id],
    }
}
function verifiedPlan(tables, state, build) {
    const r = marker(state, build),
        p = r.generated
    ensure(
        p?.version === 1 &&
            ['matured-local-policy', 'legacy-verified-result'].includes(p.basis) &&
            Array.isArray(p.rewards) &&
            p.rewards.length === 1 &&
            object(p.rewards[0]) &&
            p.rewards[0].itemtype === 3 &&
            p.rewards[0].itemnum === 1 &&
            Array.isArray(p.drop_ids) &&
            p.drop_ids.length === 1,
        'DNA tree sealed result is damaged',
        ErrorCode.GameConfig,
    )
    const fruit = tables.find('pet_feed_item', p.rewards[0].itemid)
    ensure(
        fruit?.type === 3 && fruit.homedropId === p.drop_ids[0] && tables.find('common_item', fruit.id),
        'DNA tree sealed fruit mapping is unavailable',
        ErrorCode.GameConfig,
    )
    return p
}
export function dnaTreeReady(state, build, now) {
    const r = marker(state, build)
    return !!r.generated && r.ready > 0 && now >= r.ready
}
export function dnaTreeHarvestPlan(tables, state, build, now) {
    ensure(dnaTreeReady(state, build, now), 'DNA fruit tree is not ready', ErrorCode.InvalidArgument)
    return verifiedPlan(tables, state, build)
}
function begin(state, build, now, timing, water, initial) {
    ensure(uint(now), 'Invalid DNA tree clock', ErrorCode.InvalidTime)
    const old = marker(state, build),
        ready = now + (initial ? timing.grow : 0) + timing.pre
    ensure(
        positive(ready) && uint(old.cycle + 1) && uint(now + water[0] + 1),
        'DNA tree clock overflow',
        ErrorCode.GameConfig,
    )
    const { cycle_seed_id, ...next } = old
    ledger(state).roots[build.guid] = {
        ...next,
        cycle: old.cycle + 1,
        ready,
        water_at: now + water[0] + 1,
        water_cycle: water[0],
        water_max: water[1],
        generated: undefined,
    }
    Object.assign(build.crop_info, {
        state: initial ? 2 : 3,
        state_start_time: now,
        state_finish_time: initial ? now + timing.grow : ready,
        grow_cost_time: initial ? timing.grow : 0,
        pre_cost_time: initial ? timing.pre : 0,
        fruit_grow_water_num: water[1],
        fruit_grow_start_water_time: now,
        fruit_grow_finish_water_time: now,
        water_num: build.crop_info.water_max,
    })
    delete build.crop_info.dna_fruit_drop_result
    schedule(state)
}
export function waterDnaTree(tables, state, build, now) {
    const d = dnaTreeDefinition(tables, tables.find('home_seeds', build.crop_info.seed_id)),
        r = marker(state, build),
        crop = build.crop_info
    if (!r.ready && crop.state === 1)
        begin(
            state,
            build,
            now,
            cropGrowth(tables.find('home_seeds', crop.seed_id), tables, state, build),
            d.water,
            true,
        )
    else {
        ensure(
            !r.generated &&
                now < r.ready &&
                crop.fruit_grow_water_num < r.water_max &&
                now > crop.fruit_grow_finish_water_time + r.water_cycle,
            'DNA tree does not need watering',
            ErrorCode.InvalidArgument,
        )
        crop.fruit_grow_water_num = r.water_max
        crop.fruit_grow_finish_water_time = now
        crop.water_num = crop.water_max
        ledger(state).roots[build.guid] = { ...r, water_at: now + r.water_cycle + 1 }
        schedule(state)
    }
}
export function advanceDnaTree(tables, state, build, now, rng = randomInt) {
    verifiedPlan(tables, state, build)
    const before = marker(state, build)
    recordFruitTreeHarvest(tables, state, build, before.cycle, rng, dnaTreeStarAdapter, before.cycle_seed_id)
    const d = dnaTreeDefinition(tables, tables.find('home_seeds', build.crop_info.seed_id))
    begin(
        state,
        build,
        now,
        cropGrowth(tables.find('home_seeds', build.crop_info.seed_id), tables, state, build),
        d.water,
        false,
    )
}
// Moves the current round back in time. The fruit itself is rolled by the
// normal refresh, in the same order as for trees that ripen on their own.
export function ripenDnaTree(state, build, now) {
    const r = marker(state, build),
        crop = build.crop_info,
        early = r.ready - now
    if (!r.ready || early <= 0) return false
    ledger(state).roots[build.guid] = { ...r, ready: now, water_at: 0 }
    for (const key of [
        'state_start_time',
        'state_finish_time',
        'fruit_grow_start_water_time',
        'fruit_grow_finish_water_time',
    ])
        if (crop[key]) crop[key] -= early
    schedule(state)
    return true
}
export function clearDnaTree(state, guid) {
    if (state.home?.dnaTrees?.version !== 1) return
    const root = ledger(state)
    if (!root?.roots[guid]) return
    delete root.roots[guid]
    schedule(state)
}
function ownHome(tables, state, background) {
    if (!state.home?.dnaTreeSchedule?.next_at) return false
    if (
        state.home.dnaTrees?.version !== 1 ||
        state.home.dnaTrees.owner_id !== state.player?.basic_info?.id ||
        !object(state.home.dnaTrees.roots) ||
        !object(state.home.dnaTrees.counters)
    )
        return false
    if (background) return true
    if (!homeMaps.has(tables))
        homeMaps.set(tables, Number(tables.get('game').find((r) => r.title === 'HOME_ID')?.value))
    return state.world.map_id === homeMaps.get(tables)
}
export function dnaTreePersistence(options) {
    const original = options.persistWhen
    return {
        ...options,
        persistWhen: (draft, base) =>
            (draft.home?.dnaTrees?.revision ?? 0) !== (base.home?.dnaTrees?.revision ?? 0) ||
            fruitTreeStarsRevision(draft) !== fruitTreeStarsRevision(base) ||
            (typeof original === 'function' ? original(draft, base) : !!original),
    }
}
export function dnaTreesDue(tables, state, now, background = false) {
    if (!ownHome(tables, state, background)) return false
    const s = state.home.dnaTreeSchedule
    ensure(
        s.version === 1 && positive(s.next_at) && Array.isArray(s.entries) && s.entries[0]?.at === s.next_at,
        'DNA tree deadline index is damaged',
        ErrorCode.GameConfig,
    )
    return now >= s.next_at
}
export function refreshDnaTrees(tables, state, now, background = false) {
    if (!dnaTreesDue(tables, state, now, background)) return []
    const home = state.home,
        original = ledger(state),
        next = {
            ...home,
            builds: home.builds.slice(),
            dnaTrees: { ...original, roots: { ...original.roots }, counters: { ...original.counters } },
        },
        draft = { ...state, home: next },
        positions = new Map(home.builds.map((b, i) => [b.guid, i])),
        changed = new Map()
    const due = home.dnaTreeSchedule.entries
        .filter((e) => e.at <= now)
        .sort((a, b) => a.ready - b.ready || a.guid - b.guid)
    for (const e of due) {
        const index = positions.get(e.guid),
            before = next.builds[index]
        ensure(before, 'DNA tree deadline root is missing', ErrorCode.GameConfig)
        const r = marker(draft, before)
        ensure(
            r.cycle === e.cycle && r.seed_id === e.seed_id && r.ready === e.ready,
            'DNA tree deadline belongs to another cycle',
            ErrorCode.GameConfig,
        )
        const build = { ...before, crop_info: { ...before.crop_info } },
            crop = build.crop_info
        if (now >= r.ready && !r.generated) {
            let p
            try {
                const source = r.cycle_seed_id ? { ...r, seed_id: r.cycle_seed_id } : r
                p = generate(draft, build, source, dnaTreeDefinition(tables, tables.find('home_seeds', source.seed_id)))
            } catch (error) {
                if (!(error instanceof GameError)) throw error
                next.dnaTrees.roots[e.guid] = { ...r, suspended: true }
                warn(error.message, r.seed_id)
                continue
            }
            next.dnaTrees.roots[e.guid] = { ...r, generated: p, water_at: 0 }
            crop.dna_fruit_drop_result = {
                build_guid: build.guid,
                reward: { rewards: structuredClone(p.rewards) },
                drop_ids: p.drop_ids.slice(),
            }
            changed.set(e.guid, build)
            next.builds[index] = build
        } else if (!r.generated && r.water_at && now >= r.water_at && now < r.ready) {
            next.dnaTrees.roots[e.guid] = { ...r, water_at: 0 }
            crop.fruit_grow_water_num = 0
            crop.water_num = 0
            changed.set(e.guid, build)
            next.builds[index] = build
        }
    }
    schedule(draft)
    state.home = next
    if (changed.size) state.homeRevision = (state.homeRevision ?? 0) + 1
    return [...changed.values()]
}

export const dnaTreeStarAdapter = {
    validate: dnaTreeDefinition,
    apply(tables, state, build, target) {
        const record = marker(state, build)
        if (record.generated) verifiedPlan(tables, state, build)
        ledger(state).roots[build.guid] = {
            ...record,
            seed_id: target.id,
            ...(record.cycle > 0 ? { cycle_seed_id: record.cycle_seed_id ?? record.seed_id } : {}),
        }
        build.crop_info.seed_id = target.id
        schedule(state)
    },
}
function sealedTreeRecord(d, build, crop, entropy) {
    const result = crop.dna_fruit_drop_result
    const rewards = result?.reward?.rewards,
        ids = result?.drop_ids,
        fruit = rewards?.length === 1 && object(rewards[0]) ? d.byItem.get(rewards[0].itemid) : null,
        ready =
            crop.state === 2
                ? crop.state_finish_time + crop.pre_cost_time
                : crop.state === 3
                  ? crop.state_finish_time
                  : 0
    ensure(
        fruit &&
            rewards[0].itemtype === 3 &&
            rewards[0].itemnum === 1 &&
            ids?.length === 1 &&
            ids[0] === fruit.drop_id &&
            positive(ready) &&
            (!result.build_guid || result.build_guid === build.guid),
        'Legacy DNA tree seal requires review',
        ErrorCode.GameConfig,
    )
    return {
        version: 1,
        seed_id: crop.seed_id,
        cycle: 1,
        entropy,
        ready,
        water_at: 0,
        generated: {
            version: 1,
            basis: 'legacy-verified-result',
            rewards: structuredClone(rewards),
            drop_ids: ids.slice(),
        },
    }
}

// A captured tree contributes only the current cycle. Login rebuilds the
// schedule and initializes star records after the destination UID is known.
export function restoreDnaTreeCycle(tables, state, build, crop, at) {
    const d = dnaTreeDefinition(tables, tables.find('home_seeds', crop.seed_id))
    const entropy = Number.parseInt(hash([state.player.basic_info.id, build.guid, crop]).slice(0, 8), 16)
    const record = { version: 1, seed_id: crop.seed_id, cycle: 0, entropy, ready: 0, water_at: 0 }
    if (crop.state === 1) {
        if (crop.state_finish_time || crop.dna_fruit_drop_result || crop.grow_cost_time || crop.pre_cost_time)
            return false
    } else {
        const growing = crop.state === 2
        if (!growing && crop.state !== 3) return false
        const ready = crop.state_finish_time + (growing ? crop.pre_cost_time : 0)
        if (
            !positive(ready) ||
            ready <= crop.state_start_time ||
            !uint(crop.pre_cost_time) ||
            !uint(crop.grow_cost_time) ||
            (growing &&
                (!crop.grow_cost_time ||
                    !crop.pre_cost_time ||
                    crop.state_finish_time !== crop.state_start_time + crop.grow_cost_time))
        )
            return false
        const [interval, maximum] = d.water
        const last = crop.fruit_grow_finish_water_time
        if (!uint(crop.fruit_grow_water_num) || crop.fruit_grow_water_num > maximum || !uint(last) || last > ready)
            return false
        if (crop.dna_fruit_drop_result) {
            if (ready > at) return false
            Object.assign(record, sealedTreeRecord(d, build, crop, entropy))
        } else {
            if (ready <= at || !last || last > at || !uint(last + interval + 1)) return false
            Object.assign(record, {
                cycle: 1,
                ready,
                water_cycle: interval,
                water_max: maximum,
                water_at: crop.fruit_grow_water_num ? last + interval + 1 : 0,
            })
        }
    }
    ledger(state, true).roots[build.guid] = record
    return true
}

export function prepareDnaTrees(tables, state, now) {
    if (!state.home) return false
    let changed = false
    try {
        if (state.home.dnaTrees !== undefined) ledger(state)
    } catch (error) {
        if (!(error instanceof GameError)) throw error
        warn(error.message)
        return false
    }
    for (const build of state.home.builds) {
        const crop = build.crop_info
        if (!crop?.seed_id || (crop.main_build_guid && crop.main_build_guid !== build.guid)) continue
        const seed = tables.find('home_seeds', crop.seed_id)
        if (seed?.harvestType !== 3) continue
        const root = ledger(state, true)
        if (Object.hasOwn(root.roots, build.guid)) {
            const saved = root.roots[build.guid]
            if (!object(saved)) {
                warn('DNA tree lifecycle record is damaged', seed.id)
                continue
            }
            if (saved.version !== 1 || saved.suspended) continue
            try {
                const r = marker(state, build)
                ensure(
                    r.ready === 0
                        ? crop.state === 1 && !r.generated && r.cycle === 0
                        : r.cycle > 0 && [2, 3].includes(crop.state),
                    'DNA tree public clock contradicts its lifecycle',
                    ErrorCode.GameConfig,
                )
                if (r.generated) verifiedPlan(tables, state, build)
                else if (r.ready)
                    ensure(
                        positive(r.water_cycle) && positive(r.water_max),
                        'DNA tree watering lifetime is damaged',
                        ErrorCode.GameConfig,
                    )
            } catch (error) {
                if (!(error instanceof GameError)) throw error
                root.roots[build.guid] = { ...saved, suspended: true }
                warn(error.message, seed.id)
            }
            continue
        }
        try {
            const d = dnaTreeDefinition(tables, seed),
                raw = structuredClone(crop),
                entropy = Number.parseInt(hash([root.owner_id, build.guid, raw]).slice(0, 8), 16),
                result = crop.dna_fruit_drop_result
            if (result !== undefined) {
                root.roots[build.guid] = sealedTreeRecord(d, build, crop, entropy)
            } else {
                state.home.dnaTreeLegacyArchive ??= {}
                state.home.dnaTreeLegacyArchive[build.guid] = {
                    version: 1,
                    source: 'unsealed-type3-root',
                    crop_info: raw,
                }
                root.roots[build.guid] = { version: 1, seed_id: seed.id, cycle: 0, entropy, ready: 0, water_at: 0 }
                Object.assign(crop, {
                    state: 1,
                    state_finish_time: 0,
                    grow_cost_time: 0,
                    pre_cost_time: 0,
                    fruit_grow_water_num: 0,
                    fruit_grow_finish_water_time: 0,
                })
            }
            changed = true
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            warn(error.message, seed.id)
        }
    }
    if (state.home.dnaTrees) schedule(state)
    if (changed) state.homeRevision = (state.homeRevision ?? 0) + 1
    refreshDnaTrees(tables, state, now)
    return changed
}
