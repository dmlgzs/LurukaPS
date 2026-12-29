import { cropRipe, harvestField, sowFieldByPet, waterField } from './handlers/farming.js'
import { chooseFarmSeed, storeFarmHarvest } from './farm-storage.js'
import { farmSeedAllocator } from './farm-seed-identities.js'
import { farmWorkSlots, matchesFarmWorker } from './farm-work-context.js'
import { homeConstant } from './home-buffs.js'
import { petView } from './roster-draft.js'
import { actorReader } from './roster-index.js'
import { refreshPerennialWater } from './perennial-crops.js'
import { refreshDnaTrees } from './dna-fruit-trees.js'
import { cropGrowth, prepareCropHarvest, planExtraSeed, wateringUpgrade } from './crop-rewards.js'
import {
    cropBuffs,
    seedHarvestChance,
    seedSavingChance,
    sowingGrowthReduction,
    waterUpgradeChance,
} from './crop-buffs.js'

// Background farm work while the client is not running the home scene. In the
// home scene the client drives every pet itself (HomePet._OnBoardCast nearby,
// HomeModule_Pet.TryRunOffscreenFieldWork elsewhere), so this must not run then.
// It mirrors TryRunOffscreenFieldWork: one field per action, the first eligible
// field in building order, and the same eligibility checks.
const cooldowns = new Map([
    [1001, 'HOME_PET_AUTOSOW_COOLDOWN'],
    [1002, 'HOME_PET_AUTOWATER_COOLDOWN'],
    [1003, 'HOME_PET_AUTOHARVEST_COOLDOWN'],
])
// Harvest frees fields and sowing prepares them, so ties go in that order.
const order = [1003, 1001, 1002]

function workers(tables, state) {
    const assigned = actorReader(petView(state)),
        result = []
    for (const house of state.home.builds) {
        if (!house.auto_info || !house.locate || house.status !== 1) continue
        for (const capacity of order) {
            const pet = assigned(house.auto_info[farmWorkSlots.get(capacity)])
            if (!matchesFarmWorker(tables, house, capacity, pet) || pet.work_pause) continue
            result.push({
                house,
                pet,
                capacity,
                block: house.auto_info.block_id,
                key: `${house.guid}:${capacity}`,
                cooldown: Math.max(1, homeConstant(tables, cooldowns.get(capacity))),
            })
        }
    }
    return result
}
export const farmHasWorkers = (tables, state) => workers(tables, state).length > 0

// Growing and watering overlap for a tree. An unavailable waterer must
// never hide a harvest from a different worker. Only the root owns a clock.
function planTree(tables, state, field, since) {
    const { build, kind } = field,
        crop = build.crop_info
    const dna = kind === 3,
        home = state.home
    const root = dna ? home.dnaTrees?.roots?.[build.guid] : home.perennialCrops?.[build.guid]
    field.stage = -1
    if (
        root?.version !== 1 ||
        root.seed_id !== crop.seed_id ||
        root.suspended ||
        root.water_suspended ||
        (dna && home.dnaTrees.owner_id !== state.player.basic_info.id)
    )
        return
    if (crop.state === 1 && root.cycle === 0) {
        field.stage = 1
        field.ready = Math.max(since, crop.state_start_time ?? 0)
        return
    }
    if (![2, 3].includes(crop.state) || !(root.cycle > 0)) return
    if (dna && !root.generated && !home.dnaTreeSchedule?.next_at) return
    const ready = dna ? root.ready : home.cropOutcomes?.[build.guid]?.ready
    if (!Number.isSafeInteger(ready) || ready <= 0) return
    field.stage = 2
    field.ready = Math.max(since, ready)
    if (root.generated) return
    const seed = tables.find('home_seeds', root.cycle_seed_id ?? root.seed_id)
    const [interval, maximum] = dna
        ? [root.water_cycle, root.water_max]
        : String(seed?.needWaterCycle).split('|').map(Number)
    if (!(interval > 0 && maximum > 0)) return
    const reset = dna ? root.water_at : root.water_reset_at
    if (!reset && !(crop.fruit_grow_water_num < maximum)) return
    const fruitStart = crop.state === 2 ? crop.state_finish_time : crop.state_start_time
    const waterAt = Math.max(since, fruitStart, reset || 0, (crop.fruit_grow_finish_water_time ?? 0) + interval + 1)
    if (waterAt < ready) field.waterAt = waterAt
}
function advanceTreeClocks(tables, state, at) {
    // Share the scheduled transitions (including DNA deadline/GUID order).
    // They can replace build rows; callers must reacquire the working root.
    refreshPerennialWater(tables, state, at, true)
    refreshDnaTrees(tables, state, at, true)
}

// One season of an ordinary crop is about nine reads and writes of the player
// draft, and a week away can hold tens of thousands of them. They run on plain
// copies and are written back once. Trees are rare and use the request code.
function openFarm(tables, state, treeFrom) {
    const list = workers(tables, state),
        houses = new Map()
    if (!list.length) return { workers: list, houses, fields: [], treeFrom }
    for (const worker of list) {
        if (!houses.has(worker.house.guid)) {
            const { seeds, crops } = worker.house.auto_info
            houses.set(worker.house.guid, {
                build: worker.house,
                auto_info: {
                    seeds: (seeds ?? []).map((item) => ({ ...item })),
                    crops: (crops ?? []).map((item) => ({ ...item })),
                },
            })
        }
        worker.store = houses.get(worker.house.guid)
        worker.seeds = new Map()
    }
    const fields = []
    for (const build of state.home.builds) {
        const crop = build.crop_info
        if (!crop || !build.locate || build.status !== 1) continue
        if (crop.main_build_guid && crop.main_build_guid !== build.guid) continue
        const kind = crop.seed_id ? tables.find('home_seeds', crop.seed_id)?.harvestType : 0,
            field = { build, type: crop.field_type, kind, stage: 0, ready: 0, changed: false }
        field.plantAfter = state.home.petPlantAfter?.[build.guid] ?? 0
        if (kind === 0) field.stage = crop.main_build_guid ? -1 : 0
        else if (kind === 2 || kind === 3) planTree(tables, state, field, treeFrom)
        else if (crop.state === 1) Object.assign(field, { stage: 1, ready: crop.state_start_time })
        else if (kind === 1)
            Object.assign(field, {
                stage: crop.state === 2 ? 2 : -1,
                ready: crop.state_finish_time + crop.pre_cost_time,
                plan: state.home.cropOutcomes?.[build.guid],
            })
        else field.stage = -1
        if (field.stage === 2 && !Number.isSafeInteger(field.ready)) field.stage = -1
        if (kind) {
            field.seed = crop.seed_id
            field.sown = Number(state.home.cropSowers?.[build.guid] ?? 0)
        }
        fields.push(field)
    }
    return { workers: list, houses, fields, treeFrom }
}
function closeFarm(state, farm) {
    for (const { build, auto_info, changed } of farm.houses.values())
        if (changed)
            Object.assign(build.auto_info, {
                seeds: auto_info.seeds.filter((i) => i.itemnum > 0),
                crops: auto_info.crops,
            })
    for (const field of farm.fields) {
        if (!field.changed) continue
        const { build } = field,
            { field_type, water_max } = build.crop_info,
            home = state.home
        if (home.cropOutcomes) delete home.cropOutcomes[build.guid]
        if (home.cropSowers) delete home.cropSowers[build.guid]
        build.crop_info = { field_type, water_num: water_max, water_max }
        if (field.plantAfter && field.started >= field.plantAfter) delete home.petPlantAfter[build.guid]
        if (field.stage < 1) continue
        if (field.sown > 0) (home.cropSowers ??= {})[build.guid] = field.sown
        Object.assign(build.crop_info, {
            seed_id: field.seed,
            state: field.stage,
            state_start_time: field.started,
            state_finish_time: field.stage === 2 ? field.started + field.grow : 0,
            grow_cost_time: field.stage === 2 ? field.grow : 0,
            pre_cost_time: field.stage === 2 ? field.pre : 0,
            is_player_water: false,
            water_pet: '0',
        })
        if (field.stage !== 2) continue
        const { plan } = field
        ;(home.cropOutcomes ??= {})[build.guid] = plan
        build.crop_info.drop_result = {
            build_guid: build.guid,
            reward: { rewards: plan.rewards },
            drop_ids: plan.drop_ids,
        }
    }
}
function seedFor(tables, state, worker, type) {
    if (!worker.seeds.has(type)) {
        const chosen = chooseFarmSeed(tables, state, { crop_info: { field_type: type } }, [
                { house: worker.store, pet: worker.pet },
            ]),
            item = chosen && worker.store.auto_info.seeds.find((row) => row.itemid === chosen.itemId && row.itemnum > 0)
        worker.seeds.set(
            type,
            item && { item, config: tables.find('home_seeds', tables.find('common_item', item.itemid).subId) },
        )
    }
    return worker.seeds.get(type)
}
const stageOf = { 1001: 0, 1002: 1, 1003: 2 }
function nextAction(tables, state, farm, from, next) {
    let best = null
    for (const worker of farm.workers) {
        const free = Math.max(from, next[worker.key] ?? 0),
            stage = stageOf[worker.capacity]
        // Ties belong to the first worker in dispatch order. No field can
        // make a later worker available before its cooldown ends.
        if (best && free >= best.at) continue
        for (const field of farm.fields) {
            const wateringTree = stage === 1 && field.waterAt !== undefined
            if (!wateringTree && field.stage !== stage) continue
            if (worker.block && worker.block !== field.build.locate.block_id) continue
            let ready = wateringTree ? field.waterAt : field.ready
            if (stage === 0) {
                const seed = seedFor(tables, state, worker, field.type)
                if (!seed) continue
                // Schedule the actual sowing time during catch-up. Other fields
                // remain eligible even when this one is still cooling down.
                if (field.plantAfter > ready) ready = field.plantAfter
                if (seed.config.harvestType !== 1) ready = Math.max(ready, farm.treeFrom)
            }
            const at = Math.max(free, ready)
            if (wateringTree && at >= field.ready) continue
            if (at === from) return { at, worker, field }
            if (!best || at < best.at) best = { at, worker, field }
            if (at === free) break
        }
    }
    return best
}
// Per-pass values that depend only on the crop and on workers whose condition
// does not change until the next satiety event.
function traits(tables, state, farm, field, worker) {
    const key = `${field.seed}:${field.type}:${field.sown}:${worker.pet.guid}`
    let row = farm.traits.get(key)
    if (!row) {
        const config = tables.find('home_seeds', field.seed),
            build = { ...field.build, crop_info: { ...field.build.crop_info, water_pet: worker.pet.guid } },
            buffs = cropBuffs(tables, state, build, config)
        row = {
            ...cropGrowth(config, tables, state, build, field.sown, buffs),
            buffs,
            upgrade: waterUpgradeChance(tables, state, build, config),
        }
        farm.traits.set(key, row)
    }
    return row
}
function act(tables, state, farm, { at, worker, field }, rng) {
    if (worker.capacity === 1001) {
        const { item, config } = seedFor(tables, state, worker, field.type)
        if (config.harvestType !== 1) return false
        const chance = (worker.saving ??= seedSavingChance(tables, worker.pet))
        if (!(chance > 0 && rng(10000) < chance)) {
            item.itemnum--
            if (!item.itemnum) {
                // A later harvest in this same pass can already use the slot.
                const seeds = worker.store.auto_info.seeds
                seeds.splice(seeds.indexOf(item), 1)
                worker.seeds.clear()
            }
        }
        worker.sowing ??= sowingGrowthReduction(tables, state, worker.pet)
        worker.store.changed = true
        Object.assign(field, { kind: 1, stage: 1, seed: config.id, started: at, ready: at, sown: worker.sowing })
    } else if (worker.capacity === 1002) {
        if (field.kind !== 1) return false
        const { upgrade } = traits(tables, state, farm, field, worker)
        field.seed = wateringUpgrade(tables, state, field.seed, upgrade, rng) ?? field.seed
        const current = traits(tables, state, farm, field, worker)
        const { grow, pre, buffs } = current
        current.roll ??= prepareCropHarvest(tables, state, field.seed, field.type, buffs)
        field.plan = { ...current.roll(rng), started: at }
        Object.assign(field, { stage: 2, started: at, grow, pre, ready: at + grow + pre })
    } else {
        if (field.kind !== 1 || !field.plan || field.plan.seed_id !== field.seed) return false
        const chance = (worker.finding ??= seedHarvestChance(tables, worker.pet)),
            extra = field.plan.branch === 'normal' ? planExtraSeed(tables, field.seed, chance, rng) : []
        farm.allocateSeed ??= farmSeedAllocator(state)
        const addedSeeds = storeFarmHarvest(
            tables,
            state,
            worker.store,
            [...field.plan.rewards, ...extra],
            farm.allocateSeed,
        )
        worker.store.changed = true
        // Only seeds routed to this box can change the next choice.
        if (addedSeeds) for (const other of farm.workers) if (other.store === worker.store) other.seeds.clear()
        Object.assign(field, { kind: 0, stage: 0, ready: at, seed: 0, sown: 0, plan: undefined })
    }
    field.changed = true
    return true
}
// Runs all actions due in [ledger.from, to]. Returns the updated ledger, the
// time of the next action, and whether this pass stopped at its action limit.
export function advanceFarm(tables, state, ledger, to, rng, limit, treeFrom = ledger.from) {
    const next = { ...ledger.next }
    let from = ledger.from,
        actions = 0,
        farm = openFarm(tables, state, treeFrom)
    farm.traits = new Map()
    for (;;) {
        const action = nextAction(tables, state, farm, from, next)
        const done = !action || action.at > to
        if (done || actions >= limit) {
            closeFarm(state, farm)
            if (done && to >= treeFrom) advanceTreeClocks(tables, state, to)
            const live = new Set(farm.workers.map((worker) => worker.key))
            for (const key of Object.keys(next)) if (!live.has(key) || next[key] <= from) delete next[key]
            return {
                ledger: { from: done ? Math.max(from, to) : from, next },
                nextAt: done ? (action?.at ?? null) : to + 1,
                actions,
                limited: !done,
            }
        }
        const { at, worker, field } = action
        if (!act(tables, state, farm, action, rng)) {
            closeFarm(state, farm)
            if (field.kind === 2 || field.kind === 3) advanceTreeClocks(tables, state, at)
            const c = { state, tables, now: at, randomInt: rng },
                { home } = state,
                build = home.builds.find((row) => row.guid === field.build.guid)
            if (worker.capacity === 1001) sowFieldByPet(tables, c, home, build, 0, worker)
            else if (worker.capacity === 1002) {
                waterField(tables, c, home, build, true, worker)
                // Nobody reports WaterFinish for background work.
                build.crop_info.water_pet = '0'
            } else if (field.kind === 3 && !home.dnaTrees.roots[build.guid]?.generated) {
                // A suspended or unindexed legacy root cannot pay a harvest.
                // Do not spin on it every worker cooldown before login repair.
                farm = openFarm(tables, state, treeFrom)
                farm.fields = farm.fields.filter((candidate) => candidate.build.guid !== build.guid)
                farm.traits = new Map()
                continue
            } else if (cropRipe(tables, state, build, at)) harvestField(tables, c, home, build, true, worker)
            farm = openFarm(tables, state, treeFrom)
            farm.traits = new Map()
        }
        next[worker.key] = at + worker.cooldown
        from = at
        actions++
    }
}
export function nextFarmAction(tables, state, ledger, treeFrom = ledger.from) {
    return nextAction(tables, state, openFarm(tables, state, treeFrom), ledger.from, ledger.next)?.at ?? null
}
