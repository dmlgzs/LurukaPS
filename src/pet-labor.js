import { ErrorCode } from './error-codes.js'
import policy from '../configs/pet-labor-policy.json' with { type: 'json' }
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const efficiencies = new WeakMap()

function covered(tables, minimum, maximum) {
    const rows = tables.get('home_labor_efficiency')
    let scores = efficiencies.get(rows)
    if (!scores) {
        scores = new Set(rows.map((row) => row.id).filter(positive))
        efficiencies.set(rows, scores)
    }
    if (maximum - minimum + 1 > scores.size) return false
    for (let score = minimum; score <= maximum; score++) if (!scores.has(score)) return false
    return true
}

// An old assignment can retain a positive grade missing from the current
// efficiency table. Never substitute an adjacent grade or rewrite that pet.
export function configuredLaborGrade(tables, grade) {
    return positive(grade) && covered(tables, grade, grade)
}

export function petLaborDefinitions(tables, configId) {
    const row = tables.find('pet_home_talent', configId)
    // Pets without a home profile have no configured work types.
    if (!row) return []
    ensure(
        typeof row.laborType === 'string' && typeof row.laborScoreLimit === 'string',
        'Missing pet labor definition fields',
        ErrorCode.GameConfig,
    )
    const types = row.laborType === '' ? [] : row.laborType.split('|').map(Number)
    const ranges = row.laborScoreLimit === '' ? [] : row.laborScoreLimit.split('|')
    ensure(
        types.length === ranges.length && new Set(types).size === types.length,
        'Mismatched or duplicate pet labor definitions',
        ErrorCode.GameConfig,
    )
    return types.map((laborId, index) => {
        const tokens = ranges[index].split('#'),
            [minimum, maximum] = tokens.map(Number)
        ensure(
            positive(laborId) && tables.find('home_labor_type', laborId),
            'Invalid pet labor type configuration',
            ErrorCode.GameConfig,
        )
        ensure(
            tokens.length === 2 &&
                tokens.every((token) => /^\d+$/.test(token)) &&
                positive(minimum) &&
                positive(maximum) &&
                minimum <= maximum,
            'Invalid pet initial labor score range',
            ErrorCode.GameConfig,
        )
        // Efficiency IDs are scores in the current client, not a training cap.
        ensure(
            covered(tables, minimum, maximum),
            'Pet labor score has no efficiency configuration',
            ErrorCode.GameConfig,
        )
        return { laborId, minimum, maximum }
    })
}

// The local untrained profile stores its initial score as a placeholder
// ceiling. Current 6517 samples use zero. Never erase distinct trained data.
export function presentLaborInfo(rows) {
    if (!Array.isArray(rows)) return rows
    let result = rows
    for (const [i, row] of rows.entries()) {
        if (row?.labor_exp !== 0 || !positive(row.labor_grade) || row.upper_labor_grade !== row.labor_grade) continue
        if (result === rows) result = rows.slice()
        result[i] = { ...row, upper_labor_grade: policy.untrainedWireUpperGrade }
    }
    return result
}

// Explicit local policy: no official creation distribution or training ceiling
// has been recovered. Ordinary wild catches roll within each initial range.
// Other sources retain their historical minimum; training stays frozen.
function requireLocalPolicy(policy) {
    ensure(
        policy?.version === 1 &&
            policy.mode === 'local' &&
            policy.userApproved === true &&
            policy.notOfficial === true &&
            policy.training === 'not-implemented' &&
            policy.officiallyVerified === false &&
            policy.initialGrade === 'configured-minimum' &&
            policy.wildCatchGrade === 'uniform-configured-range' &&
            policy.upperGrade === 'initial-grade' &&
            policy.untrainedWireUpperGrade === 0 &&
            policy.initialExp === 0 &&
            policy.existingRecords === 'preserve',
        'Pet labor initialization policy is unavailable',
        ErrorCode.GameConfig,
    )
}

export function initialPetLaborFromPolicy(tables, configId, policy, wildCatchRng) {
    requireLocalPolicy(policy)
    return petLaborDefinitions(tables, configId).map(({ laborId, minimum, maximum }) => {
        const grade = wildCatchRng && minimum !== maximum ? minimum + wildCatchRng(maximum - minimum + 1) : minimum
        return { labor_id: laborId, labor_grade: grade, upper_labor_grade: grade, labor_exp: policy.initialExp }
    })
}

export function fixedPetLabor(tables, configId, text, policy) {
    requireLocalPolicy(policy)
    const definitions = petLaborDefinitions(tables, configId)
    ensure(typeof text === 'string', 'Missing customized pet labor scores', ErrorCode.GameConfig)
    const tokens = text === '' ? [] : text.split('|'),
        scores = tokens.map(Number)
    ensure(
        tokens.length === definitions.length &&
            tokens.every((token) => /^\d+$/.test(token)) &&
            scores.every((score) => positive(score) && tables.find('home_labor_efficiency', score)),
        'Invalid customized pet labor scores',
        ErrorCode.GameConfig,
    )
    return definitions.map(({ laborId }, index) => ({
        labor_id: laborId,
        labor_grade: scores[index],
        upper_labor_grade: scores[index],
        labor_exp: 0,
    }))
}
