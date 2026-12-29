import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
const catalogs = new WeakMap()
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function tabs(tables) {
    if (!catalogs.has(tables))
        catalogs.set(tables, new Map(tables.get('home_building_type').map((r) => [r.id, r.homeManageTab])))
    return catalogs.get(tables)
}
export function homeHubStationPets(state) {
    const home = readDraftField(state, 'home'),
        stationed = readDraftField(home, 'stationPets') ?? []
    ensure(Array.isArray(stationed), 'Invalid home-hub stationed pets', ErrorCode.GameConfig)
    // 1.0 keeps the hub list and each ranch's productPets in separate capacity
    // domains. Project old overlapping memberships without cancelling jobs.
    const producers = new Set()
    for (const ranch of Object.values(readDraftField(home, 'ranches') ?? {})) {
        ensure(Array.isArray(ranch.product_pets), 'Invalid ranch producer list', ErrorCode.GameConfig)
        for (const row of ranch.product_pets) producers.add(String(row.pet_guid))
    }
    return stationed.filter((guid) => !producers.has(String(guid)))
}
// PageStation's full-hub confirmation withdraws the current target worker.
// Its checkbox is only shown when selecting that same worker for removal;
// a new replacement still sends the default out_hub=false. An empty target
// supplies no withdrawal identity and must not evict an arbitrary resident.
export function homeHubStationAdmission(state, incomingId, displacedId, limit, requestedOutHub = false) {
    const members = homeHubStationPets(state).map(String),
        incoming = String(incomingId),
        displaced = String(displacedId ?? '0'),
        added = !members.includes(incoming),
        replacesMember = displaced !== '0' && displaced !== incoming && members.includes(displaced),
        outHub = requestedOutHub || (added && members.length >= limit && replacesMember),
        freed = outHub && replacesMember ? 1 : 0
    return { allowed: !added || members.length - freed < limit, outHub: !!outHub }
}
export function removeHomeHubStationPet(state, id) {
    state.home.stationPets = (state.home.stationPets ?? []).filter((guid) => String(guid) !== String(id))
}
// Imported type 55 points retain their outer GUID, unlike recreated ranches.
export function restoreHomeHubOrder(tables, home, hub) {
    if (!hub?.pos_infos?.length) return
    const byType = tabs(tables)
    const owned = new Map(home.builds.map((build) => [build.guid, byType.get(build.build_type)]))
    for (const entry of Object.values(home.worldCollections ?? {})) owned.set(entry.guid, byType.get(55))
    for (const { build_type: type, builds } of hub.pos_infos) {
        const rows = (builds ?? []).filter(
            (row) =>
                uint(row.build_guid) &&
                row.build_guid > 0 &&
                owned.get(row.build_guid) === type &&
                uint(type) &&
                type > 0,
        )
        if (!rows.length) continue
        const positions = rows.map((row) => row.pos ?? 0)
        const ids = new Set(rows.map((row) => row.build_guid))
        // Invalid or ambiguous ordering must not make the home unreadable.
        if (!positions.every(uint) || new Set(positions).size !== rows.length || ids.size !== rows.length) continue
        rows.sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0))
        ;(home.hubOrders ??= {})[type] = rows.map((row) => row.build_guid)
    }
}
// The wire build_type is HomeHubTabType; each build_guid is the outer owned
// WorldMapHomeBuild identity, including fixed ranch and world-collection records.
const hubTabs = [1, 2, 3, 4]
function hubOrders(tables, home, builds, types) {
    const orders = home.hubOrders ?? {}
    ensure(
        orders && typeof orders === 'object' && !Array.isArray(orders),
        'Invalid saved home-hub ordering',
        ErrorCode.GameConfig,
    )
    const groups = new Map(types.map((type) => [type, []]))
    const byType = tabs(tables)
    const add = (kind, guid) => {
        const group = groups.get(byType.get(kind))
        if (!group) return
        ensure(uint(guid) && guid > 0, 'Invalid home-hub building identity', ErrorCode.GameConfig)
        group.push(guid)
    }
    for (const b of builds ?? home.builds) add(b.build_type, b.guid)
    if (!builds) {
        // 6553 only needs the outer identities projected by ranchPayloads
        // and worldCollectionPayloads, not their products or inventories.
        for (const ranch of Object.values(home.ranches ?? {})) add(53, ranch.guid)
        for (const entry of Object.values(home.worldCollections ?? {})) add(55, entry.guid)
    }
    for (const [type, guids] of groups) {
        const available = new Set(guids)
        ensure(available.size === guids.length, 'Duplicate home-hub building identity', ErrorCode.GameConfig)
        const saved = orders[type] ?? []
        ensure(
            Array.isArray(saved) && saved.every((id) => uint(id) && id > 0) && new Set(saved).size === saved.length,
            'Invalid saved home-hub positions',
            ErrorCode.GameConfig,
        )
        const ordered = saved.filter((id) => available.delete(id))
        ordered.push(...[...available].sort((a, b) => a - b))
        groups.set(type, ordered)
    }
    return groups
}
export function homeHubPayload(tables, state, builds) {
    // 6102 numbers each tab from zero. 6553 echoes those positions,
    // while saved orders only contain the building identities.
    const pos_infos = Array.from(hubOrders(tables, state.home, builds, hubTabs), ([build_type, ordered]) => ({
        build_type,
        builds: ordered.map((build_guid, pos) => ({ pos, build_guid })),
    }))
    const station_pets = homeHubStationPets(state)
    const labor = state.home.automation?.labor
    const working = state.home.workStates?.managed
    const satiety_zero_work_pets = []
    for (const pet_guid of station_pets) {
        const record = labor?.[pet_guid]
        if (working?.[pet_guid] === 1 && record && !record.paused && uint(record.emptySince) && record.emptySince > 0)
            satiety_zero_work_pets.push({ pet_guid, start_time: record.emptySince })
    }
    return { pos_infos, station_pets, satiety_zero_work_pets }
}
export function changeHomeHubPosition(tables, state, request) {
    const { type, source_pos: source = 0, target_pos: target = 0 } = request
    ensure(hubTabs.includes(type), 'Unknown home-hub tab', ErrorCode.HomeHubPosErr)
    const order = hubOrders(tables, state.home, undefined, [type]).get(type)
    // Optional uint32 fields may omit position zero. A drag must still
    // supply at least one endpoint, and both must be present in this tab.
    ensure(
        (request.source_pos !== undefined || request.target_pos !== undefined) &&
            uint(source) &&
            uint(target) &&
            source < order.length &&
            target < order.length,
        'Home-hub position does not exist in this tab',
        ErrorCode.HomeHubPosErr,
    )
    if (source === target) return false
    const [moved] = order.splice(source, 1)
    order.splice(target, 0, moved)
    ;(state.home.hubOrders ??= {})[request.type] = order
    state.homeRevision = (state.homeRevision ?? 0) + 1
    return true
}
