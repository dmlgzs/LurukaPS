import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { homeHubStationPets } from './home-hub.js'
import { petView } from './roster-draft.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'

const catalogs = new WeakMap(),
    homeStatuses = new Set([1, 2, 5, 6, 7]),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function catalog(tables) {
    if (!catalogs.has(tables)) {
        const blocks = new Set(
                tables
                    .get('home_block')
                    .filter((row) => row.blockType === 2)
                    .map((row) => row.id),
            ),
            rows = tables.get('game').filter((row) => row.title === 'HOME_PET_RANCH_PRODUCE_ATTRIBUTE'),
            capacity = Number(rows[0]?.value)
        ensure(
            blocks.size > 0 &&
                [...blocks].every((id) => uint(id) && id > 0) &&
                rows.length === 1 &&
                rows[0].type === 'int' &&
                /^\d+$/.test(String(rows[0].value)) &&
                uint(capacity) &&
                capacity > 0,
            'Home pet membership configuration unavailable',
            ErrorCode.GameConfig,
        )
        catalogs.set(tables, { blocks, capacity })
    }
    return catalogs.get(tables)
}
function identity(value) {
    ensure(
        (typeof value === 'string' && /^\d{1,20}$/.test(value)) ||
            (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0),
        'Invalid home pet membership identity',
        ErrorCode.GameConfig,
    )
    const n = BigInt(value)
    ensure(n <= 0xffffffffffffffffn, 'Home pet membership identity outside uint64', ErrorCode.GameConfig)
    return n.toString()
}
function counts(tables, state) {
    const model = catalog(tables),
        hub = new Set(homeHubStationPets(state).map(identity)),
        ranches = Object.values(readDraftField(readDraftBranch(state, 'home'), 'ranches') ?? {}).filter((row) =>
            model.blocks.has(row.block_id),
        ),
        pasture = new Set(),
        slots = []
    for (const ranch of ranches) {
        ensure(Array.isArray(ranch.product_pets), 'Invalid pasture pet membership', ErrorCode.GameConfig)
        const seen = new Set()
        for (const slot of ranch.product_pets) {
            ensure(
                uint(slot.slot) && slot.slot > 0 && !seen.has(slot.slot),
                'Invalid pasture membership slot',
                ErrorCode.GameConfig,
            )
            seen.add(slot.slot)
            slots.push({ id: identity(slot.pet_guid), block: ranch.block_id })
        }
    }
    const wanted = new Set([...hub, ...slots.map((row) => row.id)]),
        temporary = new Set(),
        owned = new Map()
    if (!wanted.size)
        return new Map([
            [1, 0],
            [2, 0],
        ])
    for (const list of ['trialGroup', 'cultTrial', 'abyssRun'].map((key) => readDraftField(state, key)?.pets)) {
        ensure(list === undefined || Array.isArray(list), 'Invalid temporary home pet roster', ErrorCode.GameConfig)
        for (const pet of list ?? []) temporary.add(identity(pet.guid))
    }
    for (const pet of petView(state) ?? []) {
        if (!/^\d{1,20}$/.test(String(pet.guid)) || (typeof pet.guid === 'number' && !Number.isSafeInteger(pet.guid)))
            continue
        if (!wanted.has(BigInt(pet.guid).toString())) continue
        const id = identity(pet.guid)
        if (
            id === '0' ||
            temporary.has(id) ||
            pet.trial ||
            pet.trail ||
            pet.is_trial ||
            pet.abyss ||
            ![undefined, 0, 1].includes(pet.type) ||
            ![0n, 2n].includes(BigInt(id) >> 56n)
        )
            continue
        ensure(!owned.has(id), 'Duplicate owned home pet identity', ErrorCode.GameConfig)
        owned.set(id, pet)
    }
    for (const row of slots) {
        const pet = owned.get(row.id)
        if (pet?.work_status === 6 && pet.work_build === row.block && pet.capacity_id === model.capacity)
            pasture.add(row.id)
    }
    return new Map([
        [1, [...hub].filter((id) => homeStatuses.has(owned.get(id)?.work_status)).length],
        [2, pasture.size],
    ])
}
export function homeKiboProgressValue(tables, state, tokens, facts = new Map()) {
    if (tokens.length !== 3 || tokens[0] !== 12070 || ![1, 2].includes(tokens[1]) || !uint(tokens[2]) || !tokens[2])
        return null
    const key = 'home-hub-and-pasture-members'
    if (!facts.has(key)) facts.set(key, counts(tables, state))
    return facts.get(key).get(tokens[1])
}
