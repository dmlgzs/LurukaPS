import { createHash } from 'node:crypto'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { cropGrowth, extraCropYield } from './crop-rewards.js'
import { cropYield } from './crop-buffs.js'
import { reserveTreeSurprise } from './fruit-tree-surprise.js'
import policy from '../configs/perennial-crop-policy.json' with { type: 'json' }
import { fruitTreeStarsEnabled, initializeFruitTreeStars, recordFruitTreeHarvest } from './fruit-tree-stars.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const warnings = new WeakMap()
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.officiallyVerified === false &&
        policy.harvestType === 2 &&
        policy.firstMaturity === 'table-growParam-plus-preHarvestParam-after-first-water' &&
        policy.repeatMaturity === 'table-preHarvestParam-after-accepted-harvest' &&
        policy.water === 'fill-current-request-to-configured-maximum' &&
        policy.waterCycle === 'reopen-within-the-same-fruit-round-after-each-needWaterCycle' &&
        policy.cancel === 'table-refund-remove-root-cycle-without-rng' &&
        policy.replant === 'new-planting-new-clock-new-cycle' &&
        policy.legacy === 'archive-old-clock-and-plan-restart-waiting-first-water-no-catchup' &&
        !policy.waterPenalty &&
        policy.starUpgrade === fruitTreeStarsEnabled &&
        policy.additionalYieldBonuses?.userApproved === true &&
        policy.additionalYieldBonuses.source === 'home_technology.1049' &&
        policy.additionalYieldBonuses.unit === 'per-distinct-normal-product' &&
        policy.additionalYieldBonuses.seal === 'cycle-start' &&
        policy.additionalYieldBonuses.dnaFruit === false &&
        policy.growthReduction === 'shared-cropGrowth-current1048' &&
        policy.seal === 'once-at-current-cycle-start',
    'Invalid LOCAL ordinary perennial policy',
    ErrorCode.GameConfig,
)

export function perennialDefinition(tables, config) {
    ensure(config?.harvestType === 2, 'Not an ordinary perennial crop', ErrorCode.FunctionClosed)
    ensure([1, 2].includes(config.dropType), 'Perennial drop model is not implemented', ErrorCode.FunctionClosed)
    const times = cropGrowth(config),
        water = String(config.needWaterCycle).split('|').map(Number),
        ids = String(config.homeDropId).split('|').filter(Boolean).map(Number)
    ensure(
        positive(times.grow) &&
            positive(times.pre) &&
            water.length === 2 &&
            water.every(positive) &&
            ids.length > 0 &&
            ids.every(positive) &&
            new Set(ids).size === ids.length,
        'Invalid ordinary perennial timing or drop list',
        ErrorCode.GameConfig,
    )
    ensure(!config.homeDropId_exp, 'Perennial extra experience-drop model is not implemented', ErrorCode.FunctionClosed)
    const drops = ids.map((id) => {
        const row = tables.find('home_drop', id)
        ensure(row, 'Perennial harvest drop is unavailable', ErrorCode.GameConfig)
        ensure(
            row.itemType === 3 && !row.isSurprise && !row.home_exp && !row.technologyExp,
            'Perennial normal-drop reward model is not implemented',
            ErrorCode.FunctionClosed,
        )
        ensure(
            /^[1-9]\d*$/.test(String(row.itemId)) &&
                tables.find('common_item', Number(row.itemId)) &&
                uint(row.rate) &&
                row.rate <= 10000 &&
                uint(row.minValue) &&
                uint(row.maxValue) &&
                row.maxValue >= row.minValue,
            'Invalid perennial normal-drop definition',
            ErrorCode.GameConfig,
        )
        return row
    })
    const total = drops.reduce((n, row) => n + row.rate, 0)
    ensure(positive(total), 'Perennial normal-drop pool is empty', ErrorCode.GameConfig)
    return {
        times,
        water,
        drops,
        total,
        definition: createHash('sha256')
            .update(JSON.stringify([config, drops]))
            .digest('hex'),
    }
}

function ledger(state) {
    state.home.perennialCrops ??= {}
    ensure(object(state.home.perennialCrops), 'Malformed ordinary perennial lifecycle ledger', ErrorCode.GameConfig)
    return state.home.perennialCrops
}
function marker(state, build) {
    const value = ledger(state)[build.guid]
    ensure(
        object(value) &&
            value.version === 1 &&
            value.seed_id === build.crop_info.seed_id &&
            uint(value.cycle) &&
            (value.cycle_seed_id === undefined || (positive(value.cycle_seed_id) && value.cycle > 0)),
        'Ordinary perennial root has no valid lifecycle',
        ErrorCode.GameConfig,
    )
    return value
}
function present(build, plan) {
    build.crop_info.drop_result = { build_guid: build.guid, reward: { rewards: plan.rewards }, drop_ids: plan.drop_ids }
}
function waiting(state, build) {
    ledger(state)[build.guid] = { version: 1, seed_id: build.crop_info.seed_id, cycle: 0, water_reset_at: 0 }
    if (state.home.cropOutcomes) delete state.home.cropOutcomes[build.guid]
    delete build.crop_info.drop_result
    Object.assign(build.crop_info, {
        state: 1,
        state_finish_time: 0,
        grow_cost_time: 0,
        pre_cost_time: 0,
        fruit_grow_water_num: 0,
        fruit_grow_finish_water_time: 0,
        is_player_water: false,
        water_pet: '0',
    })
    updateWaterSchedule(state)
}
export function initializePerennialPlant(tables, state, build) {
    perennialDefinition(tables, tables.find('home_seeds', build.crop_info.seed_id))
    waiting(state, build)
    initializeFruitTreeStars(tables, state, build, true)
}

function draw(rng, max) {
    const value = rng(max)
    ensure(uint(value) && value < max, 'Invalid perennial harvest random result', ErrorCode.InvalidLogic)
    return value
}
export function planPerennialHarvest(tables, config, rng, modifiers) {
    const definition = perennialDefinition(tables, config)
    let selected
    if (config.dropType === 1) {
        let pick = draw(rng, definition.total)
        selected = [
            definition.drops.find((row) => {
                pick -= row.rate
                return pick < 0
            }),
        ]
    } else selected = definition.drops.filter((row) => row.rate === 10000 || draw(rng, 10000) < row.rate)
    const rewards = [],
        drop_ids = []
    for (const row of selected) {
        const count = row.minValue + (row.maxValue > row.minValue ? draw(rng, row.maxValue - row.minValue + 1) : 0)
        if (!count) continue
        rewards.push({ itemtype: row.itemType, itemid: Number(row.itemId), itemnum: count })
        if (row.dropPath) drop_ids.push(row.id)
    }
    // Keep base selection and visual drops independent of the quantity roll.
    // Multiple rows for one item still get one chance in this round.
    if (modifiers?.extraChance && modifiers.extraCount) {
        const seen = new Set()
        for (const item of rewards) {
            if (seen.has(item.itemid)) continue
            seen.add(item.itemid)
            item.itemnum += extraCropYield(rng, modifiers)
            ensure(positive(item.itemnum), 'Perennial yield overflow', ErrorCode.GameConfig)
        }
    }
    return { definition: definition.definition, rewards, drop_ids, ...(modifiers ? { modifiers } : {}) }
}
function beginCycle(tables, state, build, now, rng, initial) {
    const config = tables.find('home_seeds', build.crop_info.seed_id)
    const previous = marker(state, build),
        times = cropGrowth(config, tables, state, build)
    ensure(
        positive(times.grow) && positive(times.pre),
        'Nonpositive perennial repeat intervals require a separate lifecycle',
        ErrorCode.FunctionClosed,
    )
    ensure(uint(now) && uint(previous.cycle + 1), 'Invalid perennial cycle clock', ErrorCode.GameConfig)
    const plan = {
        version: 1,
        kind: 'ordinary-perennial',
        seed_id: config.id,
        cycle: previous.cycle + 1,
        started: now,
        ready: now + (initial ? times.grow : 0) + times.pre,
        grow: initial ? times.grow : 0,
        pre: times.pre,
        ...planPerennialHarvest(tables, config, rng, cropYield(tables, state, config)),
    }
    ensure(uint(plan.ready), 'Perennial maturity clock overflow', ErrorCode.GameConfig)
    const surprise = reserveTreeSurprise(tables, config, (max) => draw(rng, max))
    if (surprise) plan.surprise = surprise
    state.home.cropOutcomes ??= {}
    ensure(object(state.home.cropOutcomes), 'Malformed sealed crop outcome ledger', ErrorCode.GameConfig)
    state.home.cropOutcomes[build.guid] = plan
    const { cycle_seed_id, ...next } = previous
    ledger(state)[build.guid] = { ...next, cycle: plan.cycle, water_reset_at: 0, water_suspended: false }
    Object.assign(build.crop_info, {
        state: initial ? 2 : 3,
        state_start_time: now,
        state_finish_time: now + (initial ? times.grow : times.pre),
        grow_cost_time: initial ? times.grow : 0,
        pre_cost_time: times.pre,
        fruit_grow_water_num: 0,
        fruit_grow_finish_water_time: initial ? 0 : now,
    })
    present(build, plan)
    updateWaterSchedule(state)
    return plan
}
function currentPlan(state, build) {
    const record = marker(state, build),
        plan = state.home.cropOutcomes?.[build.guid],
        crop = build.crop_info
    ensure(
        record.cycle > 0 &&
            object(plan) &&
            plan.version === 1 &&
            plan.kind === 'ordinary-perennial' &&
            plan.seed_id === (record.cycle_seed_id ?? crop.seed_id) &&
            plan.cycle === record.cycle &&
            uint(plan.started) &&
            positive(plan.ready) &&
            plan.ready > plan.started &&
            Array.isArray(plan.rewards) &&
            Array.isArray(plan.drop_ids) &&
            typeof plan.definition === 'string' &&
            /^[a-f0-9]{64}$/.test(plan.definition) &&
            plan.rewards.every((r) => r.itemtype === 3 && positive(r.itemid) && positive(r.itemnum)) &&
            plan.drop_ids.every(positive) &&
            [2, 3].includes(crop.state) &&
            crop.state_start_time === plan.started &&
            (crop.state === 2 ? crop.state_finish_time + crop.pre_cost_time : crop.state_finish_time) === plan.ready,
        'Malformed sealed ordinary perennial cycle',
        ErrorCode.GameConfig,
    )
    return plan
}
export function perennialReady(state, build, now) {
    if (marker(state, build).cycle === 0) {
        ensure(
            build.crop_info.state === 1 &&
                build.crop_info.state_finish_time === 0 &&
                !state.home.cropOutcomes?.[build.guid],
            'Malformed waiting ordinary perennial root',
            ErrorCode.GameConfig,
        )
        return false
    }
    return now >= currentPlan(state, build).ready
}
export function perennialHarvestPlan(tables, state, build, now) {
    const record = marker(state, build)
    perennialDefinition(tables, tables.find('home_seeds', record.cycle_seed_id ?? record.seed_id))
    ensure(perennialReady(state, build, now), 'Crop is not ready to harvest', ErrorCode.InvalidArgument)
    return currentPlan(state, build)
}
export function advancePerennialHarvest(tables, state, build, now, rng) {
    const before = marker(state, build)
    recordFruitTreeHarvest(tables, state, build, before.cycle, rng, perennialStarAdapter, before.cycle_seed_id)
    beginCycle(tables, state, build, now, rng, false)
}
// The stored first round keeps its original growth and pre-harvest times.
// HomeSync shows state 3 once the growth part has elapsed.
function inFruitStage(crop, now) {
    return crop.state === 3 || (crop.state === 2 && now >= crop.state_finish_time)
}
export function waterPerennialCrop(tables, state, build, now, rng) {
    const record = marker(state, build),
        crop = build.crop_info
    if (record.cycle === 0) {
        perennialReady(state, build, now)
        beginCycle(tables, state, build, now, rng, true)
    } else {
        const plan = currentPlan(state, build),
            definition = perennialDefinition(tables, tables.find('home_seeds', plan.seed_id))
        ensure(
            inFruitStage(crop, now) &&
                now < plan.ready &&
                uint(crop.fruit_grow_water_num) &&
                crop.fruit_grow_water_num < definition.water[1] &&
                uint(crop.fruit_grow_finish_water_time) &&
                now > crop.fruit_grow_finish_water_time + definition.water[0],
            'Perennial crop does not need watering',
            ErrorCode.InvalidArgument,
        )
        crop.fruit_grow_water_num = definition.water[1]
        crop.fruit_grow_finish_water_time = now
        const resetAt = now + definition.water[0] + 1
        ensure(uint(resetAt), 'Perennial watering clock overflow', ErrorCode.GameConfig)
        ledger(state)[build.guid] = {
            ...record,
            water_reset_at: resetAt < plan.ready ? resetAt : 0,
            water_suspended: false,
        }
        updateWaterSchedule(state)
    }
    crop.water_num = crop.water_max
}
// Moves the whole round back in time, so every interval inside it still agrees.
export function ripenPerennialCrop(state, build, now) {
    const plan = currentPlan(state, build),
        crop = build.crop_info,
        early = plan.ready - now
    if (early <= 0) return false
    plan.started -= early
    plan.ready = now
    crop.state_start_time -= early
    crop.state_finish_time -= early
    if (crop.fruit_grow_finish_water_time) crop.fruit_grow_finish_water_time -= early
    const record = marker(state, build)
    if (record.water_reset_at) {
        ledger(state)[build.guid] = { ...record, water_reset_at: 0 }
        updateWaterSchedule(state)
    }
    return true
}
export function clearPerennialRoot(state, guid) {
    if (!state.home.perennialCrops || !Object.hasOwn(state.home.perennialCrops, guid)) return
    delete state.home.perennialCrops[guid]
    updateWaterSchedule(state)
}

// Rebuilt on lifecycle actions, never on a normal non-due frame. The index is
// bounded by full-water perennial roots, not the number of frames/intervals.
function updateWaterSchedule(state) {
    const entries = []
    for (const [key, value] of Object.entries(state.home.perennialCrops ?? {})) {
        if (value?.water_suspended || !value?.water_reset_at) continue
        ensure(
            String(Number(key)) === key &&
                positive(Number(key)) &&
                value.version === 1 &&
                positive(value.cycle) &&
                positive(value.seed_id) &&
                positive(value.water_reset_at),
            'Malformed perennial watering schedule root',
            ErrorCode.GameConfig,
        )
        entries.push({ build_guid: Number(key), cycle: value.cycle, seed_id: value.seed_id, at: value.water_reset_at })
    }
    entries.sort((a, b) => a.at - b.at || a.build_guid - b.build_guid)
    state.home.perennialWaterSchedule = { version: 1, next_at: entries[0]?.at ?? 0, entries }
}
const homeMaps = new WeakMap()
function inOwnHome(tables, state) {
    // EnterHome currently rejects other creators; there is no visiting mode.
    if (!state.home?.perennialWaterSchedule?.next_at) return false
    if (!homeMaps.has(tables)) {
        const id = Number(tables.get('game').find((r) => r.title === 'HOME_ID')?.value)
        ensure(positive(id), 'Home scene configuration is unavailable', ErrorCode.GameConfig)
        homeMaps.set(tables, id)
    }
    return state.world.map_id === homeMaps.get(tables)
}
export function perennialWaterDue(tables, state, now, background = false) {
    if (background ? !state.home?.perennialWaterSchedule?.next_at : !inOwnHome(tables, state)) return false
    const schedule = state.home.perennialWaterSchedule
    ensure(
        schedule.version === 1 &&
            positive(schedule.next_at) &&
            Array.isArray(schedule.entries) &&
            schedule.entries[0]?.at === schedule.next_at,
        'Malformed perennial watering deadline',
        ErrorCode.GameConfig,
    )
    return now >= schedule.next_at
}
export function refreshPerennialWater(tables, state, now, background = false) {
    if (!perennialWaterDue(tables, state, now, background)) return []
    ensure(
        uint(now) && object(state.home.perennialCrops),
        'Invalid perennial watering observation',
        ErrorCode.GameConfig,
    )
    const home = state.home,
        schedule = home.perennialWaterSchedule,
        next = { ...home, builds: home.builds.slice(), perennialCrops: { ...home.perennialCrops } },
        draft = { ...state, home: next },
        positions = new Map(home.builds.map((b, i) => [b.guid, i])),
        changed = [],
        seen = new Set()
    let previousTime = 0
    for (const entry of schedule.entries) {
        ensure(
            positive(entry.build_guid) &&
                positive(entry.at) &&
                entry.at >= previousTime &&
                positive(entry.cycle) &&
                positive(entry.seed_id) &&
                !seen.has(entry.build_guid),
            'Malformed perennial watering event index',
            ErrorCode.GameConfig,
        )
        seen.add(entry.build_guid)
        previousTime = entry.at
        if (entry.at > now) continue
        const index = positions.get(entry.build_guid),
            build = home.builds[index]
        ensure(build, 'Perennial watering root is unavailable', ErrorCode.GameConfig)
        const root = marker(draft, build),
            plan = currentPlan(draft, build),
            crop = build.crop_info,
            config = tables.find('home_seeds', plan.seed_id)
        ensure(
            root.cycle === entry.cycle && root.seed_id === entry.seed_id && root.water_reset_at === entry.at,
            'Perennial watering event belongs to another cycle',
            ErrorCode.GameConfig,
        )
        let definition
        try {
            definition = perennialDefinition(tables, config)
        } catch (error) {
            if (error.code !== ErrorCode.FunctionClosed) throw error
            next.perennialCrops[build.guid] = { ...root, water_suspended: true }
            warnUnsupported(tables, config, build, error)
            continue
        }
        ensure(
            inFruitStage(crop, entry.at) &&
                uint(crop.fruit_grow_water_num) &&
                crop.fruit_grow_water_num <= definition.water[1] &&
                uint(crop.fruit_grow_finish_water_time) &&
                crop.fruit_grow_finish_water_time + definition.water[0] + 1 === entry.at,
            'Perennial watering event has an invalid source clock',
            ErrorCode.GameConfig,
        )
        next.perennialCrops[build.guid] = { ...root, water_reset_at: 0, water_suspended: false }
        if (now >= plan.ready || crop.fruit_grow_water_num === 0) continue
        const updated = { ...build, crop_info: { ...crop, fruit_grow_water_num: 0 } }
        next.builds[index] = updated
        changed.push(updated)
    }
    updateWaterSchedule(draft)
    state.home = next
    if (changed.length) state.homeRevision = (state.homeRevision ?? 0) + 1
    return changed
}
function warnUnsupported(tables, config, build, error) {
    let seen = warnings.get(tables)
    if (!seen) warnings.set(tables, (seen = new Set()))
    const key = config?.id + ':' + error.message
    if (!seen.has(key)) {
        seen.add(key)
        console.warn(
            '[perennial-crops]',
            JSON.stringify({
                event: 'unsupported-legacy-model',
                seed: config?.id,
                build: build.guid,
                reason: error.message,
                action: 'preserve-raw-root-no-offline-credit',
            }),
        )
    }
}

// Only legacy ordinary roots are reanchored. A new waiting root already has
// cycle0, and a sealed existing root is projected without another RNG call.
export function preparePerennialCrops(tables, state, now) {
    for (const build of state.home?.builds ?? []) {
        const crop = build.crop_info,
            config = tables.find('home_seeds', crop?.seed_id)
        if (config?.harvestType !== 2) continue
        try {
            perennialDefinition(tables, config)
        } catch (error) {
            if (error.code !== ErrorCode.FunctionClosed) throw error
            const old = state.home.perennialCrops?.[build.guid]
            if (object(old)) ledger(state)[build.guid] = { ...old, water_suspended: true }
            warnUnsupported(tables, config, build, error)
            continue
        }
        const saved = ledger(state)[build.guid]
        if (saved === undefined) {
            ensure(
                state.home.cropOutcomes?.[build.guid]?.kind !== 'ordinary-perennial',
                'Sealed ordinary perennial cycle lost its lifecycle marker',
                ErrorCode.GameConfig,
            )
            state.home.perennialLegacyArchive ??= {}
            ensure(
                object(state.home.perennialLegacyArchive),
                'Malformed perennial legacy archive',
                ErrorCode.GameConfig,
            )
            state.home.perennialLegacyArchive[build.guid] = {
                archived_at: now,
                crop_info: structuredClone(crop),
                ...(state.home.cropOutcomes?.[build.guid]
                    ? { outcome: structuredClone(state.home.cropOutcomes[build.guid]) }
                    : {}),
            }
            waiting(state, build)
            crop.state_start_time = now
            state.homeRevision = (state.homeRevision ?? 0) + 1
            console.warn(
                '[perennial-crops]',
                JSON.stringify({
                    event: 'legacy-cycle-reanchored',
                    build: build.guid,
                    seed: config.id,
                    action: 'waiting-first-water-no-offline-credit',
                }),
            )
        } else if (marker(state, build).cycle > 0) {
            const plan = currentPlan(state, build),
                definition = perennialDefinition(tables, tables.find('home_seeds', plan.seed_id))
            present(build, plan)
            let resetAt = 0
            if (inFruitStage(crop, crop.fruit_grow_finish_water_time) && crop.fruit_grow_water_num > 0) {
                ensure(
                    uint(crop.fruit_grow_water_num) &&
                        crop.fruit_grow_water_num <= definition.water[1] &&
                        uint(crop.fruit_grow_finish_water_time),
                    'Malformed perennial watering state',
                    ErrorCode.GameConfig,
                )
                const expected = crop.fruit_grow_finish_water_time + definition.water[0] + 1
                if (expected < plan.ready) resetAt = expected
            }
            ledger(state)[build.guid] = { ...saved, water_reset_at: resetAt, water_suspended: false }
        } else perennialReady(state, build, now)
    }
    if (state.home?.perennialCrops) {
        updateWaterSchedule(state)
        refreshPerennialWater(tables, state, now)
    }
}

export const perennialStarAdapter = {
    validate: perennialDefinition,
    apply(tables, state, build, target) {
        const record = marker(state, build)
        if (record.cycle > 0) currentPlan(state, build)
        ledger(state)[build.guid] = {
            ...record,
            seed_id: target.id,
            ...(record.cycle > 0 ? { cycle_seed_id: record.cycle_seed_id ?? record.seed_id } : {}),
        }
        build.crop_info.seed_id = target.id
        updateWaterSchedule(state)
    },
}
