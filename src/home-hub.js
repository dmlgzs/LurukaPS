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
// Restore positions only for buildings that were actually imported. Ranch
// and world-collection records can have different local instance IDs.
export function restoreHomeHubOrder(tables, home, hub) {
    if (!hub?.pos_infos?.length) return
    const byType = tabs(tables)
    const owned = new Map(home.builds.map((build) => [build.guid, byType.get(build.build_type)]))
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
export function homeHubPayload(tables, state, builds) {
    const orders = state.home.hubOrders ?? {}
    ensure(
        orders && typeof orders === 'object' && !Array.isArray(orders),
        'Invalid saved home-hub ordering',
        ErrorCode.GameConfig,
    )
    const groups = new Map([1, 2, 3, 4].map((type) => [type, []]))
    for (const b of builds) {
        const type = tabs(tables).get(b.build_type)
        if (!groups.has(type)) continue
        ensure(uint(b.guid) && b.guid > 0, 'Invalid home-hub building identity', ErrorCode.GameConfig)
        groups.get(type).push(b.guid)
    }
    const pos_infos = []
    for (const [type, guids] of groups) {
        ensure(new Set(guids).size === guids.length, 'Duplicate home-hub building identity', ErrorCode.GameConfig)
        const saved = orders[type] ?? []
        ensure(
            Array.isArray(saved) && saved.every((id) => uint(id) && id > 0) && new Set(saved).size === saved.length,
            'Invalid saved home-hub positions',
            ErrorCode.GameConfig,
        )
        const available = new Set(guids)
        const ordered = saved.filter((id) => available.has(id))
        const seen = new Set(ordered)
        ordered.push(...guids.filter((id) => !seen.has(id)).sort((a, b) => a - b))
        // 6102 numbers each tab from zero. 6553 echoes those positions,
        // while saved orders only contain the building identities.
        pos_infos.push({ build_type: type, builds: ordered.map((build_guid, pos) => ({ pos, build_guid })) })
    }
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
export function changeHomeHubPosition(state, request, hub) {
    ensure([1, 2, 3, 4].includes(request.type), 'Unknown home-hub tab', ErrorCode.HomeHubPosErr)
    const rows = hub.pos_infos.find((r) => r.build_type === request.type)?.builds ?? []
    const source = rows.findIndex((r) => r.pos === request.source_pos)
    const target = rows.findIndex((r) => r.pos === request.target_pos)
    ensure(source >= 0 && target >= 0, 'Home-hub position does not exist in this tab', ErrorCode.HomeHubPosErr)
    if (source === target) return false
    const order = rows.map((r) => r.build_guid)
    const [moved] = order.splice(source, 1)
    order.splice(target, 0, moved)
    ;(state.home.hubOrders ??= {})[request.type] = order
    state.homeRevision = (state.homeRevision ?? 0) + 1
    return true
}
