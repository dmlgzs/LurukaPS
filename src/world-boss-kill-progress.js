import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { selectedWorldDifficulty, worldDifficultyCatalogue } from './world-difficulty-catalogue.js'
import policy from '../configs/world-boss-kill-policy.json' with { type: 'json' }
import { worldBossNoDamageEnabled, worldBossNoDamageValue } from './world-boss-no-damage.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const maximum = 0xffffffffffffffffn
ensure(
    policy.version === 1 &&
        policy.condition === 15049 &&
        policy.difficulty === 'minimum' &&
        policy.source === 'selected-map-difficulty-at-death' &&
        policy.officiallyVerified === false &&
        policy.userApproved === true &&
        policy.unscopedHistoryBackfill === false &&
        policy.preserveTerminalReceipts === true,
    'Invalid world boss kill policy',
    ErrorCode.GameConfig,
)
export function worldBossKillRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 7 || !tokens.every(uint)) return false
    const [kind, selector, difficulty, map, type, enemy, count] = tokens
    // Selector1 uses the separately approved engagement/hero-HP model.
    // Nonzero difficulty retains the user's existing minimum policy.
    return (
        kind === 15049 &&
        (selector === 0 || (selector === 1 && worldBossNoDamageEnabled())) &&
        (difficulty === 0 || worldDifficultyCatalogue(tables).maps.get(map)?.has(difficulty) === true) &&
        type === 1 &&
        count > 0 &&
        tables.find('common_condition', kind)?.name === 'BigWorldDifKill' &&
        (map === 0 || tables.find('world_city', map)?.type === 1) &&
        (enemy === 0 || tables.find('enemy', enemy)?.enemyType === type)
    )
}
function progress(state) {
    const root = state.worldBossKillProgress
    if (root === undefined) return { version: 1, revision: 0, counts: {} }
    ensure(
        root &&
            typeof root === 'object' &&
            !Array.isArray(root) &&
            root.version === 1 &&
            Number.isSafeInteger(root.revision) &&
            root.revision >= 0 &&
            root.counts &&
            typeof root.counts === 'object' &&
            !Array.isArray(root.counts) &&
            Object.entries(root.counts).every(
                ([key, count]) =>
                    /^[1-9]\d*:[1-9]\d*:1:[1-9]\d*$/.test(key) &&
                    key.split(':').map(Number).every(uint) &&
                    typeof count === 'string' &&
                    count.length <= 20 &&
                    /^(0|[1-9]\d*)$/.test(count) &&
                    BigInt(count) <= maximum,
            ),
        'Malformed committed world boss kill progress',
        ErrorCode.GameConfig,
    )
    return root
}
export function worldBossKillRevision(state) {
    return progress(state).revision
}
export function worldBossKillValue(tables, state, tokens, facts = new Map()) {
    if (!worldBossKillRule(tables, tokens)) return null
    if (tokens[1] === 1) return worldBossNoDamageValue(state, tokens, facts)
    const [, , difficulty, map, type, enemy] = tokens,
        key = `world-boss-kills:${difficulty}:${map}:${type}:${enemy}`
    if (!facts.has(key)) {
        let total = 0n
        for (const [key, amount] of Object.entries(progress(state).counts)) {
            const [savedMap, savedDifficulty, savedType, savedEnemy] = key.split(':').map(Number)
            if (
                (!map || savedMap === map) &&
                savedDifficulty >= difficulty &&
                savedType === type &&
                (!enemy || savedEnemy === enemy)
            )
                total += BigInt(amount)
        }
        facts.set(key, Number(total > 0xffffffffn ? 0xffffffffn : total))
    }
    return facts.get(key)
}
export function compileWorldBossConjunction(tables, ast, param) {
    if (ast?.type !== 'and') return null
    const leaves = []
    const collect = (node) => {
        if (node?.type === 'leaf') {
            leaves.push(node.tokens)
            return true
        }
        return node?.type === 'and' && collect(node.left) && collect(node.right)
    }
    if (
        !collect(ast) ||
        leaves.length < 2 ||
        leaves.length > 32 ||
        leaves.length !== param ||
        leaves.some(
            (tokens) =>
                !worldBossKillRule(tables, tokens) || tokens[2] !== 0 || !tokens[3] || !tokens[5] || tokens[6] !== 1,
        ) ||
        new Set(leaves.map((tokens) => tokens[3])).size !== 1 ||
        new Set(leaves.map((tokens) => tokens[5])).size !== leaves.length
    )
        return null
    return { leaves }
}
export function worldBossConjunctionCounts(tables, state, rule, facts = new Map()) {
    return rule.leaves.map((tokens) => Number(worldBossKillValue(tables, state, tokens, facts) >= 1))
}
// Only the existing accepted alive->dead hook calls this producer. A new life
// of the same actor may count again; a repeated report of its corpse may not.
export function recordWorldBossKill(tables, state, entity) {
    const map = state.world.map_id
    if (
        !entity ||
        entity.hp !== 0 ||
        entity.alive_state !== 1 ||
        entity.captured ||
        entity.npc_duel ||
        state.sharedTeamRun ||
        state.combat?.map_id !== map ||
        tables.find('world_city', map)?.type !== 1
    )
        return false
    const pack = tables.find('enemy_pack', entity.pack_id),
        enemy = tables.find('enemy', entity.config_id)
    if (enemy?.enemyType !== 1 || pack?.specialCreateType === 1 || pack?.ECampType === 2) return false
    const difficulty = selectedWorldDifficulty(tables, state, map)
    ensure(uint(difficulty) && difficulty > 0, 'Invalid world kill map difficulty', ErrorCode.GameConfig)
    const old = progress(state),
        key = `${map}:${difficulty}:1:${enemy.id}`,
        previous = BigInt(old.counts[key] ?? '0')
    if (previous === maximum) return false
    ensure(old.revision < Number.MAX_SAFE_INTEGER, 'World kill revision exhausted', ErrorCode.GameConfig)
    markAchievementSource(state, 'world-boss')
    state.worldBossKillProgress = {
        version: 1,
        revision: old.revision + 1,
        counts: { ...old.counts, [key]: String(previous + 1n) },
    }
    return true
}
