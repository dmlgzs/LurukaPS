import { readDraftField } from './dirty-rows.js'

const positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff

// Shared shape/ownership checks only. Callers retain their own accepted-event
// proof, optional receipt and saturation policy; this never reconstructs IDs.
export function createOwnedPeerSetReader({ field, maximum, initial = {}, invalid }) {
    return (state) => {
        const owner = state.player.basic_info.id
        if (!positive(owner)) {
            invalid('owner')
            return null
        }
        const row = readDraftField(state, field)
        if (row === undefined) return { ...initial, version: 1, owner_id: owner, peers: [] }
        if (
            !row ||
            typeof row !== 'object' ||
            Array.isArray(row) ||
            row.version !== 1 ||
            row.owner_id !== owner ||
            !Array.isArray(row.peers) ||
            row.peers.length > maximum ||
            row.peers.some((peer) => !positive(peer) || peer === owner) ||
            new Set(row.peers).size !== row.peers.length
        ) {
            invalid('shape')
            return null
        }
        return row
    }
}
