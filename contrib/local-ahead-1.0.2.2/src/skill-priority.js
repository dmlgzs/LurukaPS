// Client 1.0.2.2 SkillProperty.GetSkillPriority (RVA 0x183CB40) reads
// skill_priority.skillId -> priority and returns 1 when the row is absent.
// CheckSkillCastCondition.SkillPriorityComparer (RVA 0x2471FB0) orders skills
// ascending by that value before testing cast conditions.
const DEFAULT_PRIORITY = 1
const analyses = new WeakMap()

function analyze(tables) {
    const cached = analyses.get(tables)
    if (cached) return cached
    const known = new Set(tables.get('skill').map((row) => row.id))
    const priorities = new Map(),
        problems = []
    for (const row of tables.get('skill_priority')) {
        const priority = Number(row.priority)
        if (!Number.isInteger(row.skillId) || row.skillId <= 0 || !Number.isFinite(priority)) {
            problems.push(`invalid-skill-priority-row:${row.skillId}:${row.priority}`)
            continue
        }
        if (!known.has(row.skillId)) {
            // The client export references skill ids that have no definition
            // row. Never throw on them: drop them from the ordering and keep a
            // diagnostic so the growth gate can disclose the client data gap.
            problems.push(`dangling-skill-priority:${row.skillId}`)
            continue
        }
        priorities.set(row.skillId, priority)
    }
    const result = { priorities, problems }
    analyses.set(tables, result)
    return result
}

export function skillPriorities(tables, diagnose = () => {}) {
    const { priorities, problems } = analyze(tables)
    for (const problem of problems) diagnose(problem)
    return priorities
}

export function skillPriority(tables, skillId, diagnose) {
    return skillPriorities(tables, diagnose).get(skillId) ?? DEFAULT_PRIORITY
}

export function compareSkillPriority(tables, a, b, diagnose) {
    return skillPriority(tables, a, diagnose) - skillPriority(tables, b, diagnose)
}
