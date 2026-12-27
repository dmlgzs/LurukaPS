import { migratePetPresetWire } from './pet-guid-preset-wire.js'
import { vehicleGuidChanges } from './vehicle-guid.js'

// Identities that end in the UID of the player who owns them: permanent and
// trial heroes (1, 5), pets (2, 9), bullets, summons, arena actors, the player
// and the abyss copies. Enemies, map objects and mails end in something else.
const owned = new Set([1n, 2n, 5n, 9n, 16n, 17n, 20n, 24n, 30n, 31n])
const LOW = 0xffffffffn
const ownerKeys = /^(owner|owner_?id|player_?id|creator_id|executor_id)$/i
// Relations with other players belong to the account and are never copied.
const relations = [
    'friends',
    'friendTimes',
    'friendApplications',
    'friendRemarks',
    'friendAcquisitionProgress',
    'blockedPlayers',
    'blockedPlayerTimes',
    'chatShields',
    'chatReads',
    'chatConversationCuts',
    'chatGroups',
    'chatIsolation',
    'chatWorldRoom',
]
// Identities these sequences issued live in the save, so a copy goes on after them.
const sequences = ['personal-world-buff:', 'mutation-source-paid-claim:']

// Returns the save as if player `to` had played it, without changing `source`.
export function copyPlayerState(protocol, source, from, to) {
    const before = BigInt(from),
        after = BigInt(to)
    const vehicles = vehicleGuidChanges(source.vehicles, to)
    const identity = (text) => {
        if (vehicles?.has(text)) return vehicles.get(text)
        const id = BigInt(text)
        return owned.has(id >> 56n) && (id & LOW) === before ? String(((id >> 32n) << 32n) | after) : text
    }
    // Cultivation runs and cult archives keep their owner in the upper half instead.
    const run = (text) => {
        const id = /^\d{10,20}$/.test(text) ? BigInt(text) : 0n
        return id >> 32n === before ? String((after << 32n) | (id & LOW)) : text
    }
    const text = (value) =>
        value.length < 17 ? value : value.replace(/(?<![\w.])\d{17,20}(?![\w.])/g, (id) => identity(id))
    const presets = new Proxy({}, { get: (_, id) => (/^\d{17,20}$/.test(id) ? identity(id) : undefined) })
    const visit = (value, key, growup) => {
        if (typeof value === 'number') return value === from && ownerKeys.test(key) ? to : value
        if (typeof value === 'string') {
            if (key === 'pet_duel_group_info') return migratePetPresetWire(protocol, value, presets, { trials: true })
            if (key === 'Cover')
                return value.replace(/^(\d+)_(\d+)_/, (all, slot, id) => (id === String(from) ? `${slot}_${to}_` : all))
            if (value === String(from) && ownerKeys.test(key)) return String(to)
            return growup || /guid$/i.test(key) ? run(text(value)) : text(value)
        }
        if (!value || typeof value !== 'object') return value
        if (Array.isArray(value)) return value.map((row) => visit(row, key, growup))
        return Object.fromEntries(
            Object.entries(value).map(([name, row]) => [
                growup ? run(text(name)) : text(name),
                visit(row, name, growup || name.startsWith('growup')),
            ]),
        )
    }
    const state = visit(source, '', false)
    state.player.basic_info.id = to
    return state
}
// The account that receives a copy keeps its own friends and chats; a new one starts without.
export function keepRelations(state, current) {
    for (const key of relations)
        if (current && Object.hasOwn(current, key)) state[key] = structuredClone(current[key])
        else delete state[key]
}
// Runs inside the transaction that saves the copy.
export function carrySequences(db, from, to) {
    const read = db.prepare('SELECT value FROM sequences WHERE name=?'),
        raise = db.prepare(
            'INSERT INTO sequences(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=max(value,excluded.value)',
        )
    for (const name of sequences) {
        const row = read.get(name + from)
        if (row) raise.run(name + to, row.value)
    }
}
