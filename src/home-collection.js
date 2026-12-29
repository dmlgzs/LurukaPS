import { readDraftField } from './dirty-rows.js'
import policy from '../configs/home-collection-policy.json' with { type: 'json' }
import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { randomInt } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { collectionDropIds, collectionItemMatches, collectionPending } from './collection-drop.js'
import {
    prepareCollectionClocks,
    markCurrentCollectionJob,
    currentHomeTalentRows,
    detachedCollectionPending,
} from './home-production-clock.js'
import { compileCollectionPlans, resolveCollectionPlan } from './home-collection-plan.js'
import { stopHomeEmptyWork } from './home-empty-work-progress.js'
import { collectionWorkerGrade } from './home-station-fit.js'
import { feedingStockBefore, sealFeedingEggs } from './collection-egg-affixes.js'

const catalogs = new WeakMap()
// Table rows never change once loaded. Every request reads the same few again.
const lists = new Map()
const list = (value) => {
    const text = String(value ?? '')
    let parsed = lists.get(text)
    if (!parsed) lists.set(text, (parsed = Object.freeze(text.split('|').filter(Boolean).map(Number))))
    return parsed
}
const changed = (state) => {
    state.homeRevision = (state.homeRevision || 0) + 1
}
const experience = (item) => item.item_type === 10 && item.item_id === 1003

// 6102 samples give 99/166/531 seconds at the same lumber station, and
// 360 seconds for its separate home XP stream. The 1000 game constant
// cannot be a minimum in seconds. TODO verify its unit at extreme boosts.
const rateScale = 10000

function catalog(tables) {
    if (!catalogs.has(tables)) {
        const stations = tables.get('home_building_homecollection')
        const worlds = tables.get('home_collection_world')
        const technology = tables
            .get('home_technology')
            .filter((row) => list(row.buffId).some((id) => [2001, 2004, 2028, 2029, 4006].includes(id)))
        catalogs.set(tables, {
            stations: new Map(stations.map((r) => [r.id, r])),
            products: new Map(tables.get('products_collection').map((r) => [r.id, r])),
            drops: new Map(tables.get('home_drop').map((r) => [r.id, r])),
            worlds: new Map(
                stations.map((s) => [s.id, worlds.filter((w) => list(s.collectiontype).includes(w.collectionType))]),
            ),
            buildings: new Map(tables.get('home_building_collection').map((row) => [row.id, row])),
            buffs: new Map(tables.get('home_buff_params').map((r) => [r.id, r])),
            technology,
            constants: new Map(tables.get('game').map((r) => [r.title, Number(r.value)])),
        })
    }
    return catalogs.get(tables)
}
export function collectionStation(tables, build) {
    return build?.build_type === 24 ? catalog(tables).stations.get(build.build_id) : undefined
}
const buffTerms = new WeakMap()
function termsOf(row) {
    if (buffTerms.has(row)) return buffTerms.get(row)
    const terms = String(row.buffCondition || '')
        .split('|')
        .filter(Boolean)
        .map((v) => v.split('#').map(Number))
    for (const term of terms) {
        ensure(
            term.length === 2 && term.every((value) => Number.isSafeInteger(value) && value > 0),
            'Invalid collection buff condition',
            ErrorCode.GameConfig,
        )
        ensure(
            [2034, 2012, 2024, 2036].includes(term[0]),
            'Collection buff condition requires support',
            ErrorCode.FunctionClosed,
        )
    }
    ensure([1, 2].includes(row.buffConditionLogic), 'Invalid collection buff condition logic', ErrorCode.GameConfig)
    buffTerms.set(row, terms)
    return terms
}
function matches(row, station, product, planId, element) {
    const terms = termsOf(row)
    const match = ([key, value]) => {
        if (key === 2034) return value === station.groupId
        if (key === 2012) return value === product
        if (key === 2024) return value === element
        return value === planId
    }
    // Current HomeBuff0601cd2e/0601cd2f treats2036 as a selected-plan
    // prerequisite even for OR rows. ResolveCollectionPlan validates this ID.
    const plans = terms.filter(([key]) => key === 2036)
    if (plans.length) {
        ensure(
            Number.isSafeInteger(planId) && planId > 0,
            'Collection buff plan context is missing',
            ErrorCode.GameConfig,
        )
        if (!plans.some(match)) return false
    }
    return row.buffConditionLogic === 2 ? !terms.length || terms.some(match) : terms.every(match)
}
const buffValues = new WeakMap()
const none = Object.freeze([])
function values(row, id) {
    let byId = buffValues.get(row)
    if (!byId) {
        const params = String(row.buffParams || '').split('|')
        byId = new Map()
        for (const [i, key] of list(row.buffId).entries())
            byId.set(key, [...(byId.get(key) ?? none), Number(params[i])])
        buffValues.set(row, byId)
    }
    return byId.get(id) ?? none
}
function buffRows(tables, state, station, pet) {
    const data = catalog(tables),
        rows = [],
        saved = (field) => state.home && readDraftField(state.home, field),
        points = saved('worldCollections'),
        levels = saved('technology')?.levels
    for (const world of data.worlds.get(station.id)) {
        const unlocked = points?.[world.id]
        if (!unlocked) continue
        const building = data.buildings.get(unlocked.build_id)
        ensure(
            building && building.groupId === world.groupId,
            'Saved collection point has no matching building',
            ErrorCode.CollectBuildNotExist,
        )
        for (const id of list(building.buffParamsId)) {
            const row = data.buffs.get(id)
            ensure(row, 'Missing collection bonus configuration', ErrorCode.GameConfig)
            rows.push(row)
        }
    }
    rows.push(...currentHomeTalentRows(tables, pet))
    for (const row of data.technology) if (levels?.[row.type]?.level === row.level) rows.push(row)
    return rows
}
export function collectionPlan(tables, state, build) {
    const data = catalog(tables),
        station = collectionStation(tables, build)
    ensure(station, 'Missing home collection station', ErrorCode.CollectBuildNotExist)
    const guid = String(build.station_pet_guid ?? '0')
    const assigned = guid === '0' ? undefined : findActor(petView(state) ?? [], guid)
    const grade = collectionWorkerGrade(tables, station, build, assigned)
    const pet = grade ? assigned : undefined
    const selected = resolveCollectionPlan(compileCollectionPlans(tables), build).selected
    const rows = buffRows(tables, state, station, pet),
        ids = new Set(selected.leaves.map((leaf) => leaf.product.id))
    let slots = station.collectionlimit
    // Keep product-dependent conditions live, but avoid testing unrelated
    // world unlocks and capacity effects again for every output stream.
    const reductions = [],
        doubles = []
    for (const row of rows) {
        if (values(row, 2001).length) reductions.push(row)
        if (values(row, 2004).length) doubles.push(row)
        if (!values(row, 2028).length && !values(row, 2029).length && !values(row, 4006).length) continue
        if (!matches(row, station, 0, selected.id)) continue
        for (const id of [2028, 2029]) for (const product of values(row, id)) ids.add(product)
        for (const amount of values(row, 4006)) slots += amount
    }
    ensure(
        Number.isSafeInteger(slots) &&
            slots > 0 &&
            Number.isSafeInteger(station.collectionlatticelimit) &&
            station.collectionlatticelimit > 0,
        'Invalid collection storage limits',
        ErrorCode.GameConfig,
    )
    let speed = 0
    if (grade) {
        const efficiency = tables.find('home_labor_efficiency', grade)
        ensure(
            efficiency && Number.isFinite(efficiency.GatherTimeReduct),
            'Missing collection labor grade',
            ErrorCode.GameConfig,
        )
        const fatigue =
            pet.satiety_val < data.constants.get('PET_HOME_TIRED_SATIETY')
                ? data.constants.get('HOME_LABOR_GATHER_DECREASE')
                : rateScale
        speed = Math.max(0, efficiency.GatherTimeReduct) * fatigue
    }
    const streams = [...ids].map((id) => {
        const product = data.products.get(id),
            drop = data.drops.get(product?.homeDropId)
        ensure(product, 'Missing collection product', ErrorCode.CollectProductConfNotFound)
        ensure(drop, 'Missing collection drop', ErrorCode.CollectDropConfNotFound)
        ensure(
            !product.technologyExp && !drop.technologyExp && !drop.home_exp,
            'Collection product variant requires support',
            ErrorCode.FunctionClosed,
        )
        const itemIds = collectionDropIds(tables, drop)
        ensure(
            [drop.minValue, drop.maxValue, drop.rate, drop.dropTime].every(Number.isSafeInteger) &&
                drop.minValue > 0 &&
                drop.maxValue >= drop.minValue &&
                drop.rate >= 0 &&
                drop.rate <= 10000 &&
                drop.dropTime > 0,
            `Invalid collection drop definition (product ${id}, drop ${product.homeDropId})`,
            ErrorCode.GameConfig,
        )
        let reduction = 0
        for (const row of reductions) {
            if (!matches(row, station, id, selected.id)) continue
            for (const amount of values(row, 2001)) reduction += amount
        }
        // Preserve the fractional labor bonus through the final integer
        // division. Time reductions add; the XP clock runs at its base rate.
        const scaled = drop.dropTime * ((rateScale - reduction) * rateScale - speed)
        const homeXp = drop.itemType === 10 && itemIds.length === 1 && itemIds[0] === 1003
        const seconds = homeXp ? drop.dropTime : Math.floor(scaled / (rateScale * rateScale))
        ensure(
            Number.isSafeInteger(scaled) && seconds > 0,
            'Invalid collection production period',
            ErrorCode.GameConfig,
        )
        // HomeCollectBuildData separates experience from the material list.
        // Keep its independent drop rate and amount, even with talent 2004.
        if (homeXp && !policy.doubleHomeExperience) return { product: id, drop, itemIds, seconds, doubleChance: 0 }
        let doubleChance = 0
        for (const row of doubles)
            if (matches(row, station, id, selected.id, drop.elementTypeId))
                for (const amount of values(row, 2004)) doubleChance += amount
        return { product: id, drop, itemIds, seconds, doubleChance: Math.min(10000, doubleChance) }
    })
    return { station, pet, streams, slots, stack: station.collectionlatticelimit, planId: selected.id }
}
function preparePlanWire(tables, build) {
    const selection = resolveCollectionPlan(compileCollectionPlans(tables), build)
    const data = wire(build)
    if (selection.needsInitialization) {
        data.product_choose_id = selection.selected.id
        data.choose_time ??= '0'
        return true
    }
    return false
}
export function selectHomeCollectionPlan(tables, state, request, now) {
    ensure(
        [request.build_guid, request.product_choose_id].every(
            (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff,
        ),
        'Invalid collection plan selection',
        ErrorCode.InvalidArgument,
    )
    const build = state.home?.builds?.find(
        (row) => row.guid === request.build_guid && row.build_type === 24 && row.locate && [1, 4].includes(row.status),
    )
    ensure(build, 'Collection building is not owned or ready', ErrorCode.CollectBuildNotExist)
    const entry = compileCollectionPlans(tables).get(build.build_id)
    ensure(entry, 'Missing home collection station', ErrorCode.GameConfig)
    ensure(
        entry.allowed.some((plan) => plan.id === request.product_choose_id),
        'Plan is not allowed for this station',
        ErrorCode.CollectProductnotMatch,
    )
    const selected = resolveCollectionPlan(compileCollectionPlans(tables), build)
    ensure(
        selected.selected.id === request.product_choose_id,
        'Changing to a different collection plan requires current multi-plan support',
        ErrorCode.FunctionClosed,
    )
    const initialized = preparePlanWire(tables, build)
    if (initialized) changed(state)
    retimeCollections(tables, state, now)
    return build
}
function requireExecutionPlan(tables, plan, build, job) {
    const bound = plan.pet && plan.pet.work_build === build.guid && [1, 2].includes(plan.pet.work_status)
    if (!bound && !job?.clocks?.length) return // Idle/unbound presentation is not an execution plan.
    const raw = plan.station.planID
    ensure(
        typeof raw === 'string' && /^\d+(\|\d+)*$/.test(raw),
        'Collection plan declaration is malformed',
        ErrorCode.GameConfig,
    )
    const ids = raw.split('|').map(Number)
    ensure(
        ids.every((id) => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length,
        'Collection plan declaration has invalid identities',
        ErrorCode.GameConfig,
    )
    const saved = build.collect_build_data?.product_choose_id ?? 0
    ensure(
        Number.isSafeInteger(saved) && saved >= 0 && (!saved || ids.includes(saved)),
        'Saved collection plan is outside its declaration',
        ErrorCode.GameConfig,
    )
    ensure(saved || ids.length === 1, 'Collection plan selection is not implemented', ErrorCode.FunctionClosed)
    const selected = saved || ids[0]
    const data = catalog(tables),
        rows = tables.get('home_building_collectionplan')
    const base = []
    for (const id of ids) {
        const matches = rows.filter((row) => row.id === id)
        ensure(
            matches.length === 1 && matches[0].groupId === plan.station.groupId,
            'Declared collection plan is missing or belongs to another station',
            ErrorCode.GameConfig,
        )
        const products = matches[0].products
        ensure(
            typeof products === 'string' && (!products || /^\d+(\|\d+)*$/.test(products)),
            'Declared collection plan products are malformed',
            ErrorCode.GameConfig,
        )
        for (const productId of list(products)) {
            const product = data.products.get(productId)
            ensure(product, 'Declared collection product is missing', ErrorCode.CollectProductConfNotFound)
            ensure(
                data.drops.has(product.homeDropId),
                'Declared collection drop is missing',
                ErrorCode.CollectDropConfNotFound,
            )
            if (id === selected) base.push(productId)
        }
    }
    // Extra technology/world flows cannot stand in for unresolved basic plan outputs.
    const parsed = new Set(plan.streams.map((stream) => stream.product))
    ensure(
        base.length > 0 && base.every((id) => parsed.has(id)),
        'Current collection plan execution is not implemented',
        ErrorCode.FunctionClosed,
    )
}
function wire(build) {
    return (build.collect_build_data ??= {
        guid: build.guid,
        build_id: build.build_id,
        start_time: 0,
        pet_guid: '0',
        product_infos: [],
        items: [],
    })
}
export function ensureCollectionData(state) {
    let updated = false
    for (const build of state.home?.builds ?? [])
        if (build.build_type === 24 && !build.collect_build_data) {
            wire(build)
            updated = true
        }
    if (updated) changed(state)
    return updated
}
export function homeCollectionPresentation(tables, state, build) {
    if (build.build_type !== 24 || !build.collect_build_data) return build
    const detached = detachedCollectionPending(tables, state, build.guid)
    if (!detached.length) return build
    const items = (build.collect_build_data.items ?? []).map((item) => ({ ...item }))
    for (const entry of detached) {
        const item = entry.item
        const old = items.find((row) => row.item_id === item.item_id && row.item_type === item.item_type)
        if (old) {
            ensure(
                old.item_num + item.item_num <= 0xffffffff,
                'Collection presentation quantity overflow',
                ErrorCode.GameConfig,
            )
            old.item_num += item.item_num
        } else items.push({ ...item })
    }
    return { ...build, collect_build_data: { ...build.collect_build_data, items } }
}
export function collectionStorage(plan, items) {
    let cells = 0
    for (const item of items) {
        ensure(
            Number.isSafeInteger(item.item_num) && item.item_num > 0,
            'Invalid collection stored quantity',
            ErrorCode.GameConfig,
        )
        if (experience(item)) continue
        cells += item.item_type === 14 ? item.item_num : Math.ceil(item.item_num / plan.stack)
    }
    return cells
}
function room(plan, items, stream, itemId) {
    if (stream.drop.itemType === 10 && itemId === 1003) return 0xffffffff
    const freeCells = Math.max(0, plan.slots - collectionStorage(plan, items))
    const item = items.find((r) => collectionItemMatches(r, stream.product, stream.drop.itemType, itemId))
    const tail = item && item.item_type !== 14 ? (plan.stack - (item.item_num % plan.stack)) % plan.stack : 0
    return freeCells * (stream.drop.itemType === 14 ? 1 : plan.stack) + tail
}
// A full slot count can still leave usable tails. XP never keeps a worker
// active, and a sealed random reward cannot borrow another candidate's slot.
function canStoreMaterial(plan, items, clocks) {
    if (collectionStorage(plan, items) < plan.slots) return true
    return items.some((item) => {
        if (experience(item) || item.item_type === 14 || item.item_num % plan.stack === 0) return false
        const stream = plan.streams.find((s) => s.product === item.source_product_id)
        if (!stream || stream.drop.itemType !== item.item_type || !stream.itemIds.includes(item.item_id)) return false
        const clock = clocks.find((c) => c.product === stream.product)
        if (!clock) return false
        const pending = collectionPending(stream, clock.pending)
        return !pending?.item_num || pending.item_id === item.item_id
    })
}
function publish(build, job) {
    const data = wire(build)
    data.pet_guid = job?.pet ?? '0'
    data.start_time = job?.pet && job.pet !== '0' ? job.started : 0
    const stock = new Map()
    for (const item of data.items ?? []) {
        const total = (stock.get(item.source_product_id) ?? 0) + item.item_num
        ensure(
            Number.isSafeInteger(total) && total >= 0 && total <= 0xffffffff,
            'Invalid collection product stock',
            ErrorCode.GameConfig,
        )
        stock.set(item.source_product_id, total)
    }
    data.product_infos = (job?.clocks ?? []).map((clock) => ({
        product_id: clock.product,
        collect_num: stock.get(clock.product) ?? 0,
        last_collect_time: 0,
        next_collect_time: Math.ceil(clock.next),
    }))
}
export function stopCollection(build, state, now) {
    const job = state.home?.collectionProduction?.[build.guid]
    if (job) {
        for (const clock of job.clocks)
            if (job.pet !== '0' && (!job.blocked || clock.remaining === undefined))
                clock.remaining = Math.max(0, (clock.next - now) / clock.seconds)
        job.pet = '0'
        job.blocked = false
    }
    if (build.build_type === 24) {
        publish(build, null)
        if (build.status === 4) build.status = 1
    }
}
// An invalidated dispatch cannot earn progress during the absence. Freeze
// at the last billed instant when available, preserving pending output.
function stopInactiveCollection(build, state, job, plan, now) {
    const previous = job && state.home.automation?.labor?.[job.pet]?.from
    const at = !plan.pet && Number.isSafeInteger(previous) && previous > 0 && previous <= now ? previous : now
    stopCollection(build, state, at)
    if (at < now) for (const clock of job.clocks) clock.remaining = Math.min(1, clock.remaining)
}
// Reconcile after ordinary mutations. Fractional work is retained when a
// worker/technology changes; integer wire timestamps never award work early.
export function retimeCollections(tables, state, now) {
    let updated = false
    const builds = state.home?.builds ?? [],
        jobs = state.home?.collectionProduction
    // Unplaced/orphaned saved work is retained, never deleted by a snapshot reconciliation.
    for (const build of builds) {
        if (build.build_type !== 24) continue
        if (preparePlanWire(tables, build)) updated = true
        const plan = collectionPlan(tables, state, build)
        let job = state.home.collectionProduction?.[build.guid]
        requireExecutionPlan(tables, plan, build, job)
        if (job && prepareCollectionClocks(tables, job, plan.streams, now, wire(build).items, build.build_id))
            updated = true
        if (!build.collect_build_data) {
            wire(build)
            updated = true
        }
        const active =
            build.locate &&
            [1, 4].includes(build.status) &&
            plan.pet &&
            plan.pet.work_build === build.guid &&
            [1, 2].includes(plan.pet.work_status) &&
            // An explicit pause stops the clock. Empty active workers use the tired rate.
            !plan.pet.work_pause
        if (!active) {
            if ((job?.pet !== undefined && job.pet !== '0') || build.collect_build_data.start_time) {
                stopInactiveCollection(build, state, job, plan, now)
                if (plan.pet?.work_pause && plan.pet.work_build === build.guid)
                    build.collect_build_data.pet_guid = plan.pet.guid
                updated = true
            } else if (
                build.locate &&
                (!build.station_pet_guid || build.station_pet_guid === '0') &&
                build.collect_build_data.pet_guid &&
                build.collect_build_data.pet_guid !== '0'
            ) {
                // No assignment or running clock backs this old UI reference.
                // Do not republish the job or change sealed stock and fractions.
                build.collect_build_data.pet_guid = '0'
                updated = true
            }
            continue
        }
        if (!job || job.pet !== plan.pet.guid) {
            const clocks = (job?.clocks ?? []).map(({ remaining, ...clock }) => ({
                ...clock,
                next: now + (remaining ?? 1) * clock.seconds,
            }))
            job = { ...job, pet: plan.pet.guid, started: now, clocks, blocked: false }
            if (!job.clockMigration) markCurrentCollectionJob(job, now)
            prepareCollectionClocks(tables, job, plan.streams, now)
            ;(state.home.collectionProduction ??= {})[build.guid] = job
            updated = true
        }
        const resume = job.blocked && canStoreMaterial(plan, wire(build).items, job.clocks)
        const clocks = []
        for (const stream of plan.streams) {
            let clock = job.clocks.find((c) => c.product === stream.product)
            if (!clock) {
                clock = { product: stream.product, next: now + stream.seconds, seconds: stream.seconds }
                updated = true
            } else if (resume || clock.seconds !== stream.seconds) {
                const remaining =
                    resume || job.blocked ? (clock.remaining ?? 1) : Math.max(0, (clock.next - now) / clock.seconds)
                clock.next = now + remaining * stream.seconds
                clock.seconds = stream.seconds
                if (!job.blocked || resume) delete clock.remaining
                updated = true
            }
            collectionPending(stream, clock.pending)
            clocks.push(clock)
        }
        if (clocks.length !== job.clocks.length) updated = true
        job.clocks = clocks
        if (resume) {
            job.blocked = false
            updated = true
        }
        publish(build, job)
    }
    if (updated) changed(state)
    return updated
}
export function collectionDue(state, now) {
    return Object.entries(state.home?.collectionProduction || {}).some(
        ([id, job]) =>
            job.pet !== '0' &&
            !job.blocked &&
            job.clocks.some((clock) => clock.next <= now) &&
            state.home.builds.some((build) => String(build.guid) === id),
    )
}
// Batch guaranteed, single-item clocks up to the next capacity change.
// Leave the boundary second (including ties) to the ordered loop below.
function settleFixedCycles(plan, streams, clocks, items, now) {
    if (!clocks.some((c) => c.next + 8 * c.seconds <= now)) return false
    const free = plan.slots - collectionStorage(plan, items)
    if (free <= 0 && !canStoreMaterial(plan, items, clocks)) return false
    const cycles = []
    for (const clock of clocks) {
        if (clock.next > now) continue
        const stream = streams.get(clock.product)
        if (
            !stream ||
            !Number.isSafeInteger(clock.seconds) ||
            stream.itemIds.length !== 1 ||
            stream.doubleChance ||
            stream.drop.rate !== 10000 ||
            stream.drop.minValue !== stream.drop.maxValue
        )
            return false
        const item_id = stream.itemIds[0],
            item_type = stream.drop.itemType
        const existing = items.find((item) => collectionItemMatches(item, clock.product, item_type, item_id))
        const item = existing ?? { item_id, item_type, item_num: 0, source_product_id: clock.product }
        const capacity = free > 0 ? Infinity : room(plan, items, stream, item_id)
        if (clock.pending !== undefined && capacity > 0) return false
        cycles.push({ clock, item, existing, amount: stream.drop.minValue, capacity })
    }
    const count = (clock, at) => (at < clock.next ? 0 : 1 + Math.floor((at - clock.next) / clock.seconds))
    const fits = (at) => {
        let left = free
        for (const { clock, item, amount, capacity } of cycles) {
            const quantity = amount * count(clock, at)
            if (!quantity || !capacity || experience(item)) continue
            if (free <= 0) {
                if (quantity >= capacity) return false
                continue
            }
            left -=
                item.item_type === 14
                    ? quantity
                    : Math.ceil((item.item_num + quantity) / plan.stack) - Math.ceil(item.item_num / plan.stack)
            if (left <= 0) return false
        }
        return true
    }
    // Preserve the order in which products first appear in the client list.
    cycles.sort((a, b) => a.clock.next - b.clock.next)
    let end = now
    if (!fits(end)) {
        let blocked = now
        end = Math.ceil(cycles[0].clock.next) - 1
        while (blocked - end > 1) {
            const at = end + Math.floor((blocked - end) / 2)
            if (fits(at)) end = at
            else blocked = at
        }
        if (end < cycles[0].clock.next) return false
    }
    for (const { clock, item, existing, amount, capacity } of cycles) {
        const n = count(clock, end)
        if (!n) continue
        if (!capacity) {
            clock.pending ??= amount
            clock.next += n * clock.seconds
            continue
        }
        const total = item.item_num + n * amount
        ensure(Number.isSafeInteger(total) && total <= 0xffffffff, 'Collection quantity overflow', ErrorCode.GameConfig)
        item.item_num = total
        if (!existing) items.push(item)
        clock.next += n * clock.seconds
    }
    return true
}
export function settleCollections(tables, state, now, rng = randomInt) {
    let updated = false
    // Preserve unmatched jobs for a later owned placement/explicit migration, not an implicit deletion.
    for (const build of state.home?.builds ?? []) {
        if (build.build_type === 24 && preparePlanWire(tables, build)) updated = true
        const job = state.home?.collectionProduction?.[build.guid]
        if (!job) continue
        const plan = collectionPlan(tables, state, build)
        requireExecutionPlan(tables, plan, build, job)
        if (prepareCollectionClocks(tables, job, plan.streams, now, wire(build).items, build.build_id)) updated = true
        if (job.pet === '0' || job.blocked || !job.clocks.some((c) => c.next <= now)) continue
        if (
            !build.locate ||
            ![1, 4].includes(build.status) ||
            plan.pet?.guid !== job.pet ||
            plan.pet.work_build !== build.guid ||
            plan.pet.work_pause ||
            ![1, 2].includes(plan.pet.work_status)
        ) {
            stopInactiveCollection(build, state, job, plan, now)
            updated = true
            continue
        }
        const items = wire(build).items
        ensure(
            job.clocks.every(
                (clock) =>
                    Number.isFinite(clock.next) &&
                    clock.next > 0 &&
                    Number.isFinite(clock.seconds) &&
                    clock.seconds > 0 &&
                    (clock.pending === undefined ||
                        (Number.isSafeInteger(clock.pending) && clock.pending >= 0) ||
                        (clock.pending && typeof clock.pending === 'object' && !Array.isArray(clock.pending))),
            ),
            'Invalid saved collection clock',
            ErrorCode.GameConfig,
        )
        const streams = new Map(plan.streams.map((s) => [s.product, s]))
        // Validate every current stream's sealed identity before producing any
        // earlier due clock. Keep retime's existing removal of obsolete flows.
        for (const clock of job.clocks) {
            const stream = streams.get(clock.product)
            if (stream) collectionPending(stream, clock.pending)
        }
        const priorEggs = feedingStockBefore(plan, items)
        if (settleFixedCycles(plan, streams, job.clocks, items, now)) updated = true
        while (!job.blocked) {
            const clock = job.clocks.reduce((best, c) => (!best || c.next < best.next ? c : best), null)
            if (!clock || clock.next > now) break
            const stream = streams.get(clock.product)
            ensure(stream, 'Saved collection clock has no product', ErrorCode.CollectProductConfNotFound)
            const at = clock.next
            const rolled = clock.pending === undefined
            if (rolled) {
                let quantity =
                    stream.drop.rate === 10000 || (stream.drop.rate > 0 && rng(0, 10000) < stream.drop.rate)
                        ? stream.drop.minValue === stream.drop.maxValue
                            ? stream.drop.minValue
                            : rng(stream.drop.minValue, stream.drop.maxValue + 1)
                        : 0
                if (quantity > 0 && stream.doubleChance > 0 && rng(0, 10000) < stream.doubleChance) quantity *= 2
                if (stream.itemIds.length === 1) clock.pending = quantity
                else {
                    const index = quantity > 0 ? rng(0, stream.itemIds.length) : 0
                    ensure(
                        Number.isSafeInteger(index) && index >= 0 && index < stream.itemIds.length,
                        'Collection candidate random source is out of range',
                        ErrorCode.GameConfig,
                    )
                    clock.pending = {
                        item_id: stream.itemIds[index],
                        item_type: stream.drop.itemType,
                        item_num: quantity,
                    }
                }
            }
            const pending = collectionPending(stream, clock.pending)
            const amount = Math.min(pending.item_num, room(plan, items, stream, pending.item_id))
            const retained = pending.item_num > amount
            if (amount) {
                let item = items.find((r) =>
                    collectionItemMatches(r, stream.product, pending.item_type, pending.item_id),
                )
                if (!item) {
                    item = {
                        item_id: pending.item_id,
                        item_type: pending.item_type,
                        item_num: 0,
                        source_product_id: stream.product,
                    }
                    items.push(item)
                }
                ensure(
                    collectionItemMatches(item, stream.product, pending.item_type, pending.item_id),
                    'Stored collection item disagrees with its product',
                    ErrorCode.GameConfig,
                )
                ensure(item.item_num + amount <= 0xffffffff, 'Collection quantity overflow', ErrorCode.GameConfig)
                item.item_num += amount
                if (typeof clock.pending === 'number') clock.pending -= amount
                else clock.pending.item_num -= amount
            }
            updated = true
            if (!retained) {
                delete clock.pending
                clock.next += clock.seconds
            }
            if (!canStoreMaterial(plan, items, job.clocks)) {
                stopHomeEmptyWork(tables, state, job.pet, at)
                job.blocked = true
                for (const c of job.clocks) c.remaining = Math.max(0, (c.next - at) / c.seconds)
            } else if (retained) {
                // Keep one sealed remainder. Missed cycles never accumulate
                // another reward or reroll the candidate while its slot is full.
                clock.next += clock.seconds
                if (rolled) settleFixedCycles(plan, streams, job.clocks, items, now)
            }
        }
        sealFeedingEggs(tables, state, job, plan, items, priorEggs)
        publish(build, job)
    }
    if (updated) changed(state)
    return updated
}
