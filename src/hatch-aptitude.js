import { createHash } from 'node:crypto'
import { hatchRandom } from './hatch-effects.js'
import { initialPetComprehension } from './pet-comprehension.js'
import { hatchAptitudePolicy } from './hatch-aptitude-rule.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parsePetGuid } from './pet-guid.js'
const object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    hash = (v) => createHash('sha256').update(v).digest('hex'),
    warned = new Set()
function ledger(state) {
    ensure(
        state.eggAptitudePlans === undefined || object(state.eggAptitudePlans),
        'Malformed hatch aptitude ledger',
        ErrorCode.GameConfig,
    )
    return state.eggAptitudePlans ?? {}
}
function decision(seed, row) {
    const roll = row.type === 2 ? 0 : hatchRandom(seed + ':aptitude-affix-trigger-v1:' + row.id)(10000)
    return { ...row, roll, triggered: row.type === 2 || roll < row.permyriad }
}
function accepted(c, egg, definitions, seed) {
    const policy = hatchAptitudePolicy({ accepting: false }),
        row = ledger(c.state)[egg.guid]
    ensure(
        object(row) &&
            row.version === 1 &&
            row.origin === 'LOCAL' &&
            row.model === policy.model &&
            row.owner_id === c.state.player.basic_info.id &&
            row.egg_guid === egg.guid &&
            row.egg_id === egg.configid &&
            uint(row.accepted_at) &&
            row.seed_hash === hash(seed) &&
            Array.isArray(row.decisions) &&
            row.decisions.length === definitions.length,
        'Accepted hatch aptitude binding is damaged',
        ErrorCode.GameConfig,
    )
    const ids = new Set()
    for (const d of row.decisions) {
        const current = definitions.find((r) => r.id === d.id)
        ensure(
            current &&
                !ids.has(d.id) &&
                current.type === d.type &&
                uint(d.permyriad) &&
                d.permyriad <= 10000 &&
                (d.type !== 2 || d.permyriad === 10000) &&
                uint(d.rate) &&
                d.rate > 0 &&
                d.offset === 0 &&
                d.rate / policy.parameterScale === d.candidates &&
                Number.isSafeInteger(d.candidates) &&
                d.candidates > 0 &&
                d.candidates <= policy.maximumCandidates,
            'Accepted hatch aptitude parameters are damaged',
            ErrorCode.GameConfig,
        )
        ids.add(d.id)
        const derived = decision(seed, d)
        ensure(
            d.roll === derived.roll && d.triggered === derived.triggered,
            'Accepted hatch aptitude decision is damaged',
            ErrorCode.GameConfig,
        )
        const key =
            d.id +
            ':' +
            current.rate +
            ':' +
            d.rate +
            ':' +
            current.permyriad +
            ':' +
            d.permyriad +
            ':' +
            current.offset
        if (
            (current.rate !== d.rate || current.permyriad !== d.permyriad || current.offset !== d.offset) &&
            !warned.has(key)
        ) {
            if (warned.size < 128) {
                warned.add(key)
                try {
                    console.warn(
                        '[hatch-aptitude]',
                        JSON.stringify({
                            affix: d.id,
                            action: 'keep-accepted-parameters',
                            accepted: d.rate,
                            current: current.rate,
                        }),
                    )
                } catch {}
            }
        }
    }
    return row
}
export function sealHatchAptitude(c, egg, definitions, seed) {
    if (!definitions?.length) return null
    ensure(
        definitions.length === 1,
        'Multiple simultaneous aptitude modifiers are not implemented',
        ErrorCode.FunctionClosed,
    )
    if (ledger(c.state)[egg.guid] !== undefined) return accepted(c, egg, definitions, seed)
    const policy = hatchAptitudePolicy(),
        decisions = definitions.map((d) => {
            const candidates = d.rate / policy.parameterScale
            ensure(
                d.offset === 0 &&
                    Number.isSafeInteger(candidates) &&
                    candidates > 0 &&
                    candidates <= policy.maximumCandidates,
                'Hatch aptitude parameter operator is not implemented',
                ErrorCode.FunctionClosed,
            )
            return decision(seed, { ...d, candidates })
        })
    const row = {
        version: 1,
        origin: 'LOCAL',
        model: policy.model,
        owner_id: c.state.player.basic_info.id,
        egg_guid: egg.guid,
        egg_id: egg.configid,
        accepted_at: c.now,
        seed_hash: hash(seed),
        decisions,
    }
    c.state.eggAptitudePlans = { ...ledger(c.state), [egg.guid]: row }
    return row
}
const strength = (rows) => rows.reduce((n, r) => n + r.level, 0)
export function readAcceptedHatchAptitude(c, egg, definitions, seed) {
    if (!definitions?.length) return null
    ensure(
        ledger(c.state)[egg.guid] !== undefined,
        'Restart hatching to accept an aptitude model',
        ErrorCode.FunctionClosed,
    )
    return accepted(c, egg, definitions, seed)
}
export function applyHatchAptitude(c, egg, definitions, seed, pet, ruleId) {
    if (!definitions?.length) return null
    const row = readAcceptedHatchAptitude(c, egg, definitions, seed),
        d = row.decisions[0],
        before = strength(pet.comprehension)
    let best = pet.comprehension,
        score = before
    if (d.triggered) {
        const rng = hatchRandom(seed + ':aptitude-candidates-v1:' + d.id)
        for (let i = 1; i < d.candidates; i++) {
            const candidate = initialPetComprehension(c.tables, ruleId, rng, { enforceRange: true }),
                next = strength(candidate)
            if (next > score) {
                best = candidate
                score = next
            }
        }
        pet.comprehension = structuredClone(best)
    }
    return {
        version: 1,
        origin: 'LOCAL',
        model: row.model,
        owner_id: row.owner_id,
        affix_id: d.id,
        type: d.type,
        rate: d.rate,
        offset: d.offset,
        permyriad: d.permyriad,
        roll: d.roll,
        triggered: d.triggered,
        samples: d.triggered ? d.candidates : 1,
        before_score: before,
        after_score: score,
    }
}
export function hatchAptitudeBirth(c, pet, ruleId) {
    const origins = c.state.hatchAptitudeOrigins
    ensure(origins === undefined || object(origins), 'Malformed hatch aptitude origins', ErrorCode.GameConfig)
    // Successful receipts are capped at 256. Keep compact lifetime provenance
    // separately so receipt eviction cannot enable a legacy aptitude reroll.
    c.state.hatchAptitudeOrigins = {
        ...origins,
        [pet.guid]: { version: 1, owner_id: c.state.player.basic_info.id, rule_id: ruleId },
    }
    return {
        version: 1,
        origin: 'LOCAL',
        model: 'builder-range-initialization-v1',
        owner_id: c.state.player.basic_info.id,
        rule_id: ruleId,
        comprehension: structuredClone(pet.comprehension),
    }
}
// Positive initialization provenance only, not a source of additional progress.
// Training does not invalidate the fact that this pet was initialized normally.
export function provenHatchAptitudePets(state) {
    const result = new Set()
    for (const [guid, p] of Object.entries(state.hatchAptitudeOrigins ?? {})) {
        if (p?.version === 1 && p.owner_id === state.player?.basic_info?.id && uint(p.rule_id) && p.rule_id > 0)
            try {
                const id = parsePetGuid(guid)
                if (id.type === 2 && id.ownerId === p.owner_id) result.add(guid)
            } catch {}
    }
    return result
}
