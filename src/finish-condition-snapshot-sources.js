import { readingAchievementRule, readingAchievementValue } from './reading-achievements.js'
import { permanentPets } from './pet-state-achievements.js'

const models = new WeakMap(),
    positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
function petModel(tables) {
    if (models.has(tables)) return models.get(tables)
    const groups = new Map(),
        defined = new Set(tables.get('pet').map((r) => r.id))
    let valid = tables.find('common_condition', 12040)?.name === 'HavePet'
    for (const r of tables.get('pet_rank')) {
        if (!positive(r.petId) || !positive(r.petGroup) || groups.has(r.petId)) valid = false
        groups.set(r.petId, r.petGroup)
    }
    const result = valid && groups.size ? { groups, defined, families: new Set(groups.values()) } : null
    models.set(tables, result)
    return result
}

// Each provider describes one condition TYPE, never an achievement ID or an
// arrangement of AND/OR. Missing source contracts are not false counters.
const providers = new Map([
    [
        12040,
        {
            compile(tables, tokens) {
                if (
                    tokens.length !== 4 ||
                    !tokens.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) ||
                    !positive(tokens[3])
                )
                    return null
                const m = petModel(tables),
                    [, group, pet, target] = tokens
                if (
                    !m ||
                    (!group && !pet) ||
                    (group && !m.families.has(group)) ||
                    (pet && (!m.defined.has(pet) || (group && m.groups.get(pet) !== group)))
                )
                    return null
                return { target }
            },
            read(tables, state, tokens, facts) {
                const pets = permanentPets(tables, state, facts),
                    m = petModel(tables)
                if (!pets || !m) return null
                const key = 'condition-have-pet-current-owned-counts'
                if (!facts.has(key)) {
                    const counts = new Map()
                    for (const p of pets.values()) {
                        const family = m.groups.get(p.config_id)
                        for (const k of [
                            `0:${p.config_id}`,
                            ...(family ? [`${family}:0`, `${family}:${p.config_id}`] : []),
                        ])
                            counts.set(k, (counts.get(k) ?? 0) + 1)
                    }
                    facts.set(key, counts)
                }
                return facts.get(key).get(`${tokens[1]}:${tokens[2]}`) ?? 0
            },
        },
    ],
    [
        15032,
        {
            compile: (tables, tokens) => (readingAchievementRule(tables, tokens) ? { target: 1 } : null),
            read: (tables, state, tokens, facts) => readingAchievementValue(tables, state, tokens, facts),
        },
    ],
])

export function compileSnapshotFinishSource(tables, tokens) {
    const source = providers.get(tokens[0])?.compile(tables, tokens)
    return source ? { ...source, sourceKey: 'snapshot:' + tokens[0] } : null
}
export function readSnapshotFinishSource(ctx, leaf) {
    return providers.get(leaf.tokens[0])?.read(ctx.tables, ctx.state, leaf.tokens, ctx.facts) ?? null
}
