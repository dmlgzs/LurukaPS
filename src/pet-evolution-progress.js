const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const warned = new Set()
function warn(state, reason, guid = '') {
    const account = state.player?.basic_info?.id ?? '',
        key = account + ':' + reason + ':' + guid
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    try {
        console.warn(
            '[pet-evolution-progress]',
            JSON.stringify({ account, reason, guid, action: 'preserve-history-exclude-unproven-contribution' }),
        )
    } catch {
        // Optional archival statistics must not break an otherwise valid action.
    }
}
export function petEvolutionProgressRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 12026 &&
        tokens[1] === 0 &&
        tokens[2] > 0 &&
        tables.find('common_condition', 12026)?.name === 'PetEvo'
    )
}
export function petEvolutionProgressValue(tables, state, tokens, facts = new Map()) {
    if (!petEvolutionProgressRule(tables, tokens)) return null
    const key = 'committed-pet-evolution-history'
    if (facts.has(key)) return facts.get(key)
    const history = state.petEvolutionHistory
    let count = 0
    if (history !== undefined && (!history || typeof history !== 'object' || Array.isArray(history))) {
        warn(state, 'invalid-history-root')
        facts.set(key, null)
        return null
    }
    for (const [guid, records] of Object.entries(history ?? {})) {
        if (
            !/^\d{1,20}$/.test(guid) ||
            BigInt(guid) === 0n ||
            BigInt(guid) > 0xffffffffffffffffn ||
            String(BigInt(guid)) !== guid ||
            !Array.isArray(records)
        ) {
            warn(state, 'invalid-history-owner', guid)
            continue
        }
        for (const record of records) {
            if (!(
                record &&
                typeof record === 'object' &&
                !Array.isArray(record) &&
                [record.from, record.to, record.time].every((n) => uint(n) && n > 0) &&
                record.from !== record.to
            )) {
                warn(state, 'invalid-history-event', guid)
                continue
            }
            // This is the successful RankUpPet producer's history, not a form,
            // inventory or rank inference. Keep historical configuration IDs
            // even when a later table no longer contains their definitions.
            // The producer appends one entry per accepted operation. A server
            // timestamp is not an operation ID and must not deduplicate rows.
            count = Math.min(0xffffffff, count + 1)
        }
    }
    facts.set(key, count)
    return count
}
