import { petView } from './roster-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { petGuidOwner, parsePetGuid } from './pet-guid.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const models = new WeakMap(),
    warnings = new Set()
function warn(state, reason) {
    const key = `${state.player?.basic_info?.id ?? 0}:${reason}`
    if (warnings.has(key)) return
    warnings.add(key)
    if (warnings.size > 256) warnings.delete(warnings.values().next().value)
    try {
        console.warn(
            '[pet-labor-score-progress] ' +
                JSON.stringify({ reason, action: 'preserve-roster-exclude-unproven-contribution' }),
        )
    } catch {
        /* Optional progress must not suppress a valid original reward. */
    }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const types = tables.get('home_labor_type'),
        scores = tables.get('home_labor_efficiency'),
        jobs = new Set(types.map((r) => r.id)),
        grades = new Set(scores.map((r) => r.id))
    ensure(
        jobs.size === types.length &&
            jobs.size > 0 &&
            [...jobs].every(positive) &&
            grades.size === scores.length &&
            grades.size > 0 &&
            [...grades].every(positive),
        'Invalid labor-score progress catalogue',
        ErrorCode.GameConfig,
    )
    const result = { jobs, grades }
    models.set(tables, result)
    return result
}
export function petLaborScoreRule(tables, tokens) {
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 4 ||
        tokens[0] !== 15026 ||
        !tokens.every(positive) ||
        tables.find('common_condition', 15026)?.name !== 'KiboJobScore'
    )
        return false
    const data = model(tables)
    return data.jobs.has(tokens[1]) && data.grades.has(tokens[2])
}
// The grades of a pet, or undefined for a layout that cannot be trusted. Those
// of a sealed pet stay as they are.
const laborGrades = new WeakMap()
function petLabor(data, pet) {
    const known = laborGrades.get(pet)
    if (known?.data === data) return known.jobs
    const jobs = new Map(),
        list = pet.labor_infos,
        valid =
            Array.isArray(list) &&
            list.every((row) => {
                if (
                    !row ||
                    !data.jobs.has(row.labor_id) ||
                    jobs.has(row.labor_id) ||
                    !uint(row.labor_grade) ||
                    (row.labor_grade !== 0 && !data.grades.has(row.labor_grade))
                )
                    return false
                jobs.set(row.labor_id, row.labor_grade)
                return true
            })
    if (!valid) return
    if (Object.isFrozen(pet) && Object.isFrozen(list) && list.every(Object.isFrozen))
        laborGrades.set(pet, { data, jobs })
    return jobs
}
function laborFacts(tables, state) {
    const data = model(tables),
        owner = petGuidOwner(state),
        temporary = new Set()
    for (const list of [
        state.trialGroup?.pets,
        state.cultTrial?.pets,
        state.abyssRun?.pets,
        Object.values(state.kiboDuelTrialProfiles ?? {}),
    ]) {
        if (list === undefined) continue
        if (!Array.isArray(list)) {
            warn(state, 'unverified-temporary-roster')
            return null
        }
        for (const pet of list)
            if (pet?.guid !== undefined) {
                try {
                    temporary.add(parsePetGuid(pet.guid).guid)
                } catch {
                    warn(state, 'invalid-temporary-identity')
                    return null
                }
            }
    }
    if (!Array.isArray(petView(state) ?? [])) {
        warn(state, 'invalid-owned-roster')
        return null
    }
    const seen = new Set(),
        result = new Map()
    for (const pet of petView(state) ?? []) {
        if (!pet || typeof pet !== 'object' || Array.isArray(pet)) {
            warn(state, 'invalid-owned-record')
            continue
        }
        if (pet.trial || pet.trail || pet.is_trial || pet.abyss || ![undefined, 0, 1].includes(pet.type)) continue
        let identity
        try {
            identity = parsePetGuid(pet.guid)
        } catch {
            warn(state, 'invalid-owned-identity')
            continue
        }
        if (
            identity.type !== 2 ||
            identity.ownerId !== owner ||
            !identity.index ||
            String(pet.guid) !== identity.guid ||
            temporary.has(identity.guid)
        )
            continue
        if (seen.has(identity.guid)) {
            result.delete(identity.guid)
            warn(state, 'duplicate-owned-identity')
            continue
        }
        seen.add(identity.guid)
        if (!tables.find('pet', pet.config_id)) {
            warn(state, 'unavailable-pet-definition')
            continue
        }
        const jobs = petLabor(data, pet)
        if (!jobs) {
            warn(state, 'unverified-labor-layout')
            continue
        }
        // Current PetData/Lua exposes laborGrade separately from its ceiling.
        // Do not reroll, clamp to an initial species range, or read upperGrade.
        result.set(identity.guid, jobs)
    }
    return [...result.values()]
}
export function petLaborScoreValue(tables, state, tokens, facts = new Map()) {
    if (!petLaborScoreRule(tables, tokens)) return null
    const key = 'current-permanent-pet-labor-scores'
    if (!facts.has(key)) facts.set(key, laborFacts(tables, state))
    const rows = facts.get(key)
    // Current achievement text says “评分超过40/65”. Interpret it literally.
    // TODO: the official backend's exact equal-boundary comparison is unknown.
    return rows === null ? null : rows.filter((jobs) => (jobs.get(tokens[1]) ?? 0) > tokens[2]).length
}
