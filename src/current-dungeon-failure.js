import { parseAchievementExpression as parseConditionExpression } from './achievement-expression.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { currentMapFormation } from './current-map-member.js'
import timeoutPolicy from '../configs/solo-dungeon-timeout-policy.json' with { type: 'json' }

const limits = new WeakMap()
export function soloTimeLimitSeconds(tables, dungeon) {
    if (!dungeon) return
    let entry = limits.get(dungeon)
    if (!entry || entry.expression !== dungeon.failCondition) {
        ensure(
            timeoutPolicy.cutoff === 'server-receipt-at-or-after-deadline',
            'Invalid solo timeout policy',
            ErrorCode.GameConfig,
        )
        entry = { expression: dungeon.failCondition, seconds: currentTimeoutDeadline(tables, dungeon, 0) }
        limits.set(dungeon, entry)
    }
    return entry.seconds
}

const warned = new WeakMap(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

function evaluateFailure(node, read) {
    if (!node) return null
    if (node.type === 'leaf') return read(node.tokens)
    const a = evaluateFailure(node.left, read),
        b = evaluateFailure(node.right, read)
    if (node.type === 'or') return a === true || b === true ? true : a === false && b === false ? false : null
    return a === false || b === false ? false : a === true && b === true ? true : null
}

// 3009#1 is observed only on a fresh lethal transition in the deployed
// formation. A downed/rescuable hero or an in-batch heal is not a wipe.
export function soloFormationDefeated(c, run, fallen) {
    const state = c.state
    if (
        !run ||
        run.status !== 2 ||
        !(
            run.battle_start_time ||
            run.wave_start_ms ||
            (state.storyCampaign === run && !run.victory_stage_count && run.loading_complete_at)
        ) ||
        run.end_time ||
        run.battle_complete ||
        run.map_id !== state.world.map_id ||
        c.sharedBattle ||
        state.sharedTeamRun ||
        state.abyssRun ||
        state.cultTrial ||
        state.combat?.npcDuel
    )
        return false
    const dungeon = c.tables.find('dungeon', run.dungeon_id)
    const expression = dungeon?.failCondition
    if (!expression) return false
    const tree = parseConditionExpression(expression)
    if (
        evaluateFailure(tree, (tokens) =>
            tokens.length === 2 && tokens[0] === 3009 && tokens[1] === 1 ? true : null,
        ) !== true
    )
        return false
    const { heroes } = currentMapFormation(state)
    if (!heroes.some((hero) => fallen.has(hero.guid))) return false
    for (const hero of heroes) {
        const saved = state.player.heros_info.battle_infos.find((row) => row.hero_id === hero.guid)
        if (saved?.hp !== 0 || saved.alive_state !== 1) return false
    }
    return true
}

// Earliest deadline which alone proves the complete expression. Unknown AND
// branches cannot be scheduled as a timeout;an OR with a proven timer can.
export function currentTimeoutDeadline(tables, dungeon, startedAt) {
    ensure(uint(startedAt), 'Shared battle start clock is malformed', ErrorCode.GameConfig)
    const tree = parseConditionExpression(dungeon.failCondition ?? ''),
        candidates = new Set()
    const visit = (node) => {
        if (!node) return
        if (node.type === 'leaf') {
            const [kind, seconds, ...rest] = node.tokens
            if (kind === 2901 && seconds > 0 && !rest.length && uint(startedAt + seconds))
                candidates.add(startedAt + seconds)
        } else {
            visit(node.left)
            visit(node.right)
        }
    }
    visit(tree)
    return (
        [...candidates]
            .sort((a, b) => a - b)
            .find((at) => currentTimeoutFailure(tables, dungeon, startedAt, at).met === true) ?? null
    )
}

// Same bounded tuple/&&/||/parentheses syntax;achievement progress evaluation
// is not used here. Unknown leaves are indeterminate,never invented false.
export function currentTimeoutFailure(tables, dungeon, startedAt, now, { diagnostics = false } = {}) {
    ensure(uint(startedAt) && uint(now) && now >= startedAt, 'Shared failure clock is malformed', ErrorCode.GameConfig)
    const expression = dungeon.failCondition ?? '',
        tree = parseConditionExpression(expression),
        unknown = new Set()
    const met =
        expression === ''
            ? false
            : evaluateFailure(tree, ([kind, seconds, ...rest]) => {
                  if (kind === 2901 && seconds > 0 && rest.length === 0) return now - startedAt >= seconds
                  unknown.add(kind)
                  return null
              })
    if (diagnostics && (unknown.size || (!tree && expression))) {
        let seen = warned.get(tables)
        if (!seen) warned.set(tables, (seen = new Set()))
        const key = dungeon.id + ':' + expression
        if (!seen.has(key) && seen.size < 64) {
            seen.add(key)
            console.warn(
                '[dungeon-failure]',
                JSON.stringify({
                    event: 'incomplete-failure-expression',
                    dungeon: dungeon.id,
                    expression,
                    unknown: [...unknown],
                    names: [...unknown].map((id) => tables.find('common_condition', id)?.name ?? null),
                }),
            )
        }
    }
    return { met, unknown: [...unknown], expression }
}
