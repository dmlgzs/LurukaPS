import contract from '../configs/teaching-scene-contract.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
function parts(text, separator) {
    const tokens = String(text ?? '').split(separator),
        values = tokens.map(Number)
    ensure(
        tokens.every((s) => /^(0|[1-9]\d*)$/.test(s)) &&
            values.length === 5 &&
            values.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) &&
            values[1] > 0 &&
            values[4] > 0,
        'Invalid teaching scene victory configuration',
        ErrorCode.GameConfig,
    )
    ensure(values[0] === 2500, 'Teaching scene victory rule is not supported', ErrorCode.InvalidLogic)
    return values
}
function sceneBinding(tables, scene) {
    const blueprint = tables.find('world_blueprint', scene.blueprintId)
    ensure(!scene.blueprintId || blueprint, 'Teaching blueprint configuration is missing', ErrorCode.GameConfig)
    const path = blueprint?.path
    ensure(
        contract.schema_version === 1 && Array.isArray(contract.bindings),
        'Teaching blueprint contract is malformed',
        ErrorCode.GameConfig,
    )
    const bindings = contract.bindings.filter((b) => b.blueprintPath === path)
    ensure(bindings.length <= 1, 'Duplicate teaching blueprint contract', ErrorCode.GameConfig)
    return bindings[0]
}

// The blueprint creates the same tagged exit after either the intermediate
// challenge or the final result. It is separate from the victory enemy group.
const exits = new WeakMap()
export function teachingSceneExit(tables, scene) {
    const binding = sceneBinding(tables, scene)
    if (!binding?.exitConditionParameter) return
    const rows = tables.get('worldmap_' + scene.id)
    const cached = exits.get(rows)
    if (cached?.params === scene.stringParam && cached?.binding === binding) return cached.exit
    const prefix = binding.exitConditionParameter + '#'
    const conditions = String(scene.stringParam ?? '')
        .split('|')
        .filter((s) => s.startsWith(prefix))
    if (!conditions.length) return
    const [, spawner, , id, count] = parts(conditions[0].slice(prefix.length), ',')
    const found = rows.filter(
        (row) =>
            row.spawnerId === spawner &&
            (!id || row.id === id) &&
            String(row.commonTag).split('|').includes(String(binding.exitTag)),
    )
    ensure(
        conditions.length === 1 && count === 1 && found.length === 1,
        'Teaching exit target is missing or ambiguous',
        ErrorCode.GameConfig,
    )
    const exit = found[0]
    exits.set(rows, { params: scene.stringParam, binding, exit })
    return exit
}
export function teachingSceneVictory(tables, scene) {
    const base = parts(scene?.victoryCondition, '#')
    const binding = sceneBinding(tables, scene)
    if (!binding) return base
    ensure(
        typeof binding.primaryConditionParameter === 'string' &&
            binding.primaryConditionParameter.length > 0 &&
            /^[0-9a-f]{64}$/.test(binding.sourceSha256),
        'Teaching target binding is malformed',
        ErrorCode.GameConfig,
    )
    const rows = String(scene.stringParam ?? '')
        .split('|')
        .filter((s) => s.split('#')[0] === binding.primaryConditionParameter)
    ensure(rows.length <= 1, 'Duplicate teaching primary target parameter', ErrorCode.GameConfig)
    if (!rows.length) return base
    const tokens = rows[0].split('#')
    ensure(
        tokens.length === 2 && tokens[1].length > 0,
        'Malformed teaching primary target parameter',
        ErrorCode.GameConfig,
    )
    const actual = parts(tokens[1], ',')
    ensure(
        actual.slice(0, 4).every((n, i) => n === base[i]),
        'Teaching primary target identity differs from scene',
        ErrorCode.GameConfig,
    )
    return actual
}
