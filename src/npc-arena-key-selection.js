import policy from '../configs/npc-arena-key-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const costFields = Array.isArray(policy.priority) ? policy.priority.slice(0, 2) : []
ensure(
    policy.schema === 1 &&
        costFields.length === 2 &&
        new Set(costFields).size === 2 &&
        costFields.every((field) => ['original_cost', 'arena_cost'].includes(field)) &&
        policy.priority.length === 4 &&
        policy.priority[2] === 'grade' &&
        policy.priority[3] === 'formation_index' &&
        Array.isArray(policy.direction) &&
        policy.direction.join(',') === 'descending,descending,descending,ascending',
    'Invalid arena KEY selection policy',
    ErrorCode.GameConfig,
)

const uint = (value) => Number.isSafeInteger(value) && value >= 0
const hasScore = (candidate) => candidate.grade !== undefined && candidate.grade !== null

function compareCosts(a, b) {
    for (const field of costFields) {
        if (a[field] !== b[field]) return a[field] > b[field] ? 1 : -1
    }
    return 0
}

// Occupied formation entries use source GUIDs and zero-based indexes. Costs and grade
// must already be normalized by the caller. This helper neither recalculates
// scores nor publishes11876; a missing score is never treated as zero.
export function selectNpcArenaKeyCandidate(candidates) {
    ensure(Array.isArray(candidates), 'Invalid arena KEY candidates', ErrorCode.GameConfig)
    const top = [],
        positions = new Set(),
        sources = new Set()
    for (const candidate of candidates) {
        ensure(
            candidate &&
                typeof candidate.source_guid === 'string' &&
                candidate.source_guid.length <= 20 &&
                /^[1-9][0-9]*$/.test(candidate.source_guid) &&
                BigInt(candidate.source_guid) <= 0xffffffffffffffffn &&
                uint(candidate.formation_index) &&
                costFields.every((field) => uint(candidate[field])) &&
                (!hasScore(candidate) || (uint(candidate.grade) && candidate.grade <= 0xffffffff)),
            'Invalid arena KEY candidate data',
            ErrorCode.GameConfig,
        )
        ensure(
            !positions.has(candidate.formation_index) && !sources.has(candidate.source_guid),
            'Duplicate arena KEY candidate',
            ErrorCode.GameConfig,
        )
        positions.add(candidate.formation_index)
        sources.add(candidate.source_guid)
        const comparison = top.length ? compareCosts(candidate, top[0]) : 1
        if (comparison > 0) top.length = 0
        if (comparison >= 0) top.push(candidate)
    }
    if (!top.length) return { kind: 'empty' }
    // A unique cost winner does not require a score from any other pet.
    if (top.length === 1) return { kind: 'selected', candidate: top[0] }
    const missing = top.filter((candidate) => !hasScore(candidate))
    if (missing.length) return { kind: 'missing-score', candidates: top, missing }
    let selected = top[0]
    for (let i = 1; i < top.length; i++) {
        const candidate = top[i]
        if (
            candidate.grade > selected.grade ||
            (candidate.grade === selected.grade && candidate.formation_index < selected.formation_index)
        )
            selected = candidate
    }
    return { kind: 'selected', candidate: selected }
}
