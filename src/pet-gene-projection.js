import { createHash } from 'node:crypto'
import programs from '../configs/pet-gene-element-programs.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { observeArtifactSource, noticeSourceFingerprint } from './source-diagnostics.js'

const caches = new WeakMap(),
    validated = new WeakMap()
const canonical = (value) =>
    Array.isArray(value)
        ? value.map(canonical)
        : value && typeof value === 'object'
          ? Object.fromEntries(
                Object.keys(value)
                    .sort()
                    .map((key) => [key, canonical(value[key])]),
            )
          : value
const hash = (value) =>
    createHash('sha256')
        .update(JSON.stringify(canonical(value)))
        .digest('hex')
function freeze(value) {
    if (value && typeof value === 'object') {
        for (const item of Object.values(value)) freeze(item)
        Object.freeze(value)
    }
    return value
}
freeze(programs)
function data(tables) {
    if (caches.has(tables)) return caches.get(tables)
    const index = (table, key = 'id') => new Map(tables.get(table).map((row) => [row[key], row]))
    const result = {
        dna: index('pet_dna'),
        skills: index('skill'),
        logic: index('skillsub_logic', 'skillId'),
        numeric: index('skillsub_attrup'),
        levels: new Map(tables.get('skill_level').map((row) => [row.skillId + ':' + row.level, row])),
    }
    caches.set(tables, result)
    return result
}
function elementProgram(tables, config, geneId) {
    let validation = validated.get(tables)
    if (!validation) {
        const bindings = [...config.dna.keys()]
            .sort((a, b) => a - b)
            .filter((id) => config.skills.get(id)?.skillType === 2 && !config.numeric.has(id))
            .map((id) => ({
                id,
                level: 1,
                skillType: 2,
                subSkillId: config.levels.get(id + ':1')?.subSkillId,
                skillLogicType: config.logic.get(id)?.skillLogicType,
            }))
        const { sourceFingerprint, ...core } = programs
        ensure(
            programs.version === 1 &&
                observeArtifactSource('pet-gene-projection.js:programs', () => programs) &&
                programs.mode === 'current-native-gene-elements' &&
                sourceFingerprint === hash(core),
            'Invalid gene element projection source',
            ErrorCode.GameConfig,
        )
        ensure(
            programs.programs &&
                typeof programs.programs === 'object' &&
                !Array.isArray(programs.programs) &&
                Object.entries(programs.programs).every(
                    ([key, program]) =>
                        Number.isSafeInteger(Number(key)) &&
                        Number(key) > 0 &&
                        String(Number(key)) === key &&
                        program?.binding?.id === Number(key),
                ),
            'Invalid gene element projection source directory',
            ErrorCode.GameConfig,
        )
        // Check the exported artifact's own consistency, not an allowlist of
        // the complete external table directory. Unrelated source changes are
        // provenance notices; every actually used binding is checked below.
        const exportedBindings = Object.values(programs.programs)
            .map((program) => program.binding)
            .sort((a, b) => a.id - b.id)
        ensure(
            programs.bindingsFingerprint === hash(exportedBindings),
            'Gene element projection source directory is inconsistent',
            ErrorCode.GameConfig,
        )
        noticeSourceFingerprint('pet-gene-projection.js:bindings', programs.bindingsFingerprint, hash(bindings))
        validation = { genes: new Set(), formulae: new Map(tables.get('element_formula').map((row) => [row.id, row])) }
        validated.set(tables, validation)
    }
    const program = programs.programs[geneId]
    ensure(program, 'Gene element projection is unavailable', ErrorCode.GeneConfIsNull)
    if (!validation.genes.has(geneId)) {
        const binding = {
            id: geneId,
            level: 1,
            skillType: config.skills.get(geneId)?.skillType,
            subSkillId: config.levels.get(geneId + ':1')?.subSkillId,
            skillLogicType: config.logic.get(geneId)?.skillLogicType,
        }
        ensure(
            hash(program.binding) === hash(binding) &&
                Array.isArray(program.elements) &&
                program.elements.length > 0 &&
                program.projection === 'native-slot0-elements-not-flat-attributes',
            'Current gene element projection binding is unavailable',
            ErrorCode.GeneConfIsNull,
        )
        for (const element of program.elements) {
            ensure(
                element?.formula && Number.isSafeInteger(element.formula.id) && element.formula.id > 0,
                'Invalid gene element source formula',
                ErrorCode.GameConfig,
            )
            const current = validation.formulae.get(element.formula.id)
            ensure(current, 'Gene element formula is unavailable', ErrorCode.GeneConfIsNull)
            ensure(typeof current.functionOutput === 'string', 'Invalid gene element formula', ErrorCode.GameConfig)
            ensure(
                current.functionOutput === element.formula.functionOutput,
                'Current gene element formula changed since projection export',
                ErrorCode.GeneConfIsNull,
            )
        }
        validation.genes.add(geneId)
    }
    return program
}

// skillType remains the current table's effect1/number2 discriminator. A number
// with a proven executable native program is not reclassified as type1.
export function isElementBackedGene(tables, geneId) {
    const config = data(tables)
    return config.dna.has(geneId) && config.skills.get(geneId)?.skillType === 2 && !config.numeric.has(geneId)
}
export function petGeneProjection(tables, geneId, level = 1) {
    const config = data(tables),
        dna = config.dna.get(geneId),
        skill = config.skills.get(geneId)
    ensure(
        dna && skill && config.levels.has(geneId + ':' + level),
        'Gene projection definition unavailable',
        ErrorCode.GeneConfIsNull,
    )
    if (skill.skillType === 2 && config.numeric.has(geneId)) return { mode: 'numeric', skillType: 2 }
    ensure(
        level === 1 && config.logic.get(geneId)?.skillLogicType === 6,
        'Gene skill execution kind is unsupported',
        ErrorCode.FunctionClosed,
    )
    const descriptor = { skill_id: geneId, skill_lv: 1, skill_slot: 0, type: 0 }
    if (skill.skillType === 1) return { mode: 'effect', skillType: 1, descriptor }
    ensure(skill.skillType === 2, 'Gene projection skill kind is unsupported', ErrorCode.FunctionClosed)
    return {
        mode: 'element',
        skillType: 2,
        descriptor,
        sourceFingerprint: programs.sourceFingerprint,
        program: elementProgram(tables, config, geneId),
    }
}
