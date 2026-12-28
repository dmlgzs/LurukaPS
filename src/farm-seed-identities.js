import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint32 = 0xffffffffn,
    uint64 = 0xffffffffffffffffn

function identity(value) {
    const text = String(value ?? '')
    if (!/^[1-9]\d{0,19}$/.test(text)) return null
    const number = BigInt(text)
    return number <= uint64 ? number : null
}

function occupiedFarmIds(state) {
    const used = new Set()
    for (const item of state.player.sbag_infos.items) {
        const id = identity(item.guid)
        if (id !== null && id <= uint32) used.add(id)
    }
    for (const build of state.home.builds)
        for (const seed of build.auto_info?.seeds ?? []) {
            const id = identity(seed.guid)
            if (id !== null) used.add(id & uint32)
        }
    return used
}

// Seed boxes may still be private copies during an offline pass. Reserve
// each new low word immediately and build the occupancy index only on demand.
export function farmSeedAllocator(state) {
    let used, cursor
    return () => {
        const next = identity(state.nextItemGuid ?? '1')
        ensure(next !== null, 'Invalid farm seed identity counter', ErrorCode.GameConfig)
        used ??= occupiedFarmIds(state)
        let candidate = next <= uint32 ? next : (cursor ?? 1n)
        // At most used.size occupied identities can be encountered before a hole.
        // Wrapping is confined to this uint32 namespace, never the bag counter.
        for (let attempts = 0; attempts <= used.size && used.has(candidate); attempts++)
            candidate = candidate === uint32 ? 1n : candidate + 1n
        ensure(!used.has(candidate), 'Farm seed identity space exhausted', ErrorCode.InvalidLogic)
        if (next <= uint32) state.nextItemGuid = String(candidate >= next ? candidate + 1n : uint32 + 1n)
        used.add(candidate)
        cursor = candidate === uint32 ? 1n : candidate + 1n
        return String(candidate)
    }
}
export function allocateFarmSeedGuid(state) {
    return farmSeedAllocator(state)()
}

export function findFarmSeedIndex(seeds, requested) {
    ensure(
        Number.isInteger(requested) && requested >= 0 && requested <= Number(uint32),
        'Invalid farm seed exchange identity',
        ErrorCode.NoMatchSeed,
    )
    let found = -1
    for (const [index, seed] of seeds.entries()) {
        const id = identity(seed.guid)
        ensure(id !== null, 'Invalid stored farm seed identity', ErrorCode.GameConfig)
        // Current PageHomeCropBox.HandleDragEffect06016e5d casts guid with conv.u4
        // before HomeBuildAutoData.Req_ExchangeSeed0601cbcf sends6155. Keep the
        // full stored uint64 for6154 withdrawals; never renumber old inventory.
        if ((id & uint32) !== BigInt(requested)) continue
        ensure(found === -1, 'Ambiguous truncated farm seed identities', ErrorCode.GameConfig)
        found = index
    }
    ensure(found >= 0, 'Seed slot does not exist', ErrorCode.NoMatchSeed)
    return found
}
