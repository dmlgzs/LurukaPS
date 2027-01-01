import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import scenePolicy from '../configs/scene-playable-completion-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const warned = new WeakMap()
const starModels = new WeakMap()
const sceneModels = new WeakMap(),
    sceneWarnings = new WeakMap()
ensure(
    scenePolicy.version === 1 &&
        scenePolicy.origin === 'LOCAL' &&
        scenePolicy.condition === 15031 &&
        scenePolicy.predicateName === 'SceneBigWorldPlayable' &&
        scenePolicy.sourceModel === 'current-map-type-query' &&
        scenePolicy.completionSource === 'committed-playable-completion-progress' &&
        scenePolicy.legacyBackfill === false &&
        scenePolicy.officiallyVerified === false,
    'Scene playable completion policy is unavailable',
    ErrorCode.GameConfig,
)

export function scenePlayableCompletionTargets(tables, map, type) {
    if (!positive(map) || !positive(type) || tables.find('world_city', map)?.type !== 1) return null
    let maps = sceneModels.get(tables)
    if (!maps) sceneModels.set(tables, (maps = new Map()))
    if (!maps.has(map)) {
        const constants = tables.get('game').filter((r) => r.title === 'EXCLUDE_PLAYABLE_TYPES')
        ensure(
            constants.length === 1 && constants[0].type === 'list<int>',
            'Scene playable exclusion configuration is unavailable',
            ErrorCode.GameConfig,
        )
        const values = String(constants[0].value).split('|').filter(Boolean).map(Number)
        ensure(values.every(uint), 'Scene playable exclusions are malformed', ErrorCode.GameConfig)
        const excluded = new Set(values),
            groups = new Map(),
            objects = new Set()
        for (const row of tables.get('worldmap_' + map)) {
            if (tables.find('world_spawner', row.spawnerId)?.objectType !== 101) continue
            ensure(
                row.cityId === map && positive(row.id) && !objects.has(row.id) && uint(row.isstory),
                'Scene playable world source is malformed',
                ErrorCode.GameConfig,
            )
            objects.add(row.id)
            // Current BuildObjectsIdByTypeBase060288c1 uses060288c4/c5:
            // skip story objects and require a displayed, nonexcluded type.
            const play = tables.find('playable', row.expandId)
            if (
                row.isstory === 1 ||
                !play ||
                excluded.has(play.type) ||
                tables.find('playable_type', play.type)?.isShowOnMap !== 1
            )
                continue
            let group = groups.get(play.type)
            if (!group) groups.set(play.type, (group = { ids: new Set(), ambiguous: false }))
            if (group.ids.has(play.id)) group.ambiguous = true
            group.ids.add(play.id)
        }
        maps.set(map, groups)
    }
    const group = maps.get(map).get(type)
    if (!group || !group.ids.size) return null // Empty is not "all complete".
    if (group.ambiguous) {
        let seen = sceneWarnings.get(tables)
        if (!seen) sceneWarnings.set(tables, (seen = new Set()))
        const key = `${map}:${type}`
        if (!seen.has(key)) {
            seen.add(key)
            console.warn(
                '[playable-completion]',
                JSON.stringify({ event: 'ambiguous-scene-playable-source', map, type }),
            )
        }
        return null
    }
    return [...group.ids].sort((a, b) => a - b)
}

export function scenePlayableCompletionRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(positive) &&
        tokens[0] === scenePolicy.condition &&
        tables.find('common_condition', tokens[0])?.name === scenePolicy.predicateName &&
        !!scenePlayableCompletionTargets(tables, tokens[1], tokens[2])
    )
}
function starThresholds(row) {
    const parts = String(row?.playScore ?? '')
        .split('|')
        .slice(0, 3)
    if (parts.length !== 3 || !parts.every((p) => /^(0|[1-9]\d*)$/.test(p))) return null
    const values = parts.map(Number)
    return values.every(uint) && values[0] < values[1] && values[1] < values[2] ? values : null
}
function validStarResult(row) {
    const value = row.star_result
    return (
        value === undefined ||
        (value &&
            uint(value.score) &&
            positive(value.time) &&
            Array.isArray(value.thresholds) &&
            value.thresholds.length === 3 &&
            value.thresholds.every(uint) &&
            value.thresholds[0] < value.thresholds[1] &&
            value.thresholds[1] < value.thresholds[2] &&
            value.stars === value.thresholds.filter((threshold) => value.score >= threshold).length)
    )
}
export function playableCompletionRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 4 &&
        tokens.every(uint) &&
        tokens[0] === 13060 &&
        tokens[1] === 0 &&
        positive(tokens[2]) &&
        tokens[3] === 1 &&
        tables.find('common_condition', 13060)?.name === 'CompleteGameplayInCertainArea' &&
        !!tables.find('playable_type', tokens[2])
    )
}
export function playableCompletionRevision(state) {
    const revision = state.playableCompletionProgress?.revision ?? 0
    ensure(uint(revision), 'Malformed playable completion revision', ErrorCode.GameConfig)
    return revision
}
function progress(state) {
    const root = state.playableCompletionProgress
    if (root === undefined) return { version: 1, revision: 0, entries: {} }
    ensure(
        root &&
            typeof root === 'object' &&
            !Array.isArray(root) &&
            root.version === 1 &&
            uint(root.revision) &&
            root.entries &&
            typeof root.entries === 'object' &&
            !Array.isArray(root.entries) &&
            Object.entries(root.entries).every(
                ([key, row]) =>
                    row &&
                    [row.map_id, row.play_id, row.type, row.finished_at].every(positive) &&
                    key === `${row.map_id}:${row.play_id}` &&
                    validStarResult(row),
            ),
        'Malformed committed playable completion progress',
        ErrorCode.GameConfig,
    )
    return root
}
// Only a newly accepted PlayableFinish with completed steps produces a fact.
// Old mutable finish caches can contain skips and are deleted on replay;
// neither they nor a score reward claim can backfill this permanent source.
export function recordPlayableCompletion(tables, state, row, finish) {
    // Current story/helper playables legitimately have type 0. An unknown
    // positive classification cannot satisfy a type goal, but this optional
    // statistic must not prevent the original playable from completing.
    if (!positive(row?.type) || !tables.find('playable_type', row.type)) {
        if (positive(row?.type)) {
            if (!warned.has(tables)) warned.set(tables, new Set())
            if (!warned.get(tables).has(row.type)) {
                warned.get(tables).add(row.type)
                console.warn('[playable-completion] ' + JSON.stringify({ event: 'unclassified-type', type: row.type }))
            }
        }
        return false
    }
    ensure(
        positive(row?.id) &&
            positive(row.type) &&
            tables.find('playable_type', row.type) &&
            finish?.play_id === row.id &&
            finish.map_id === state.world.map_id &&
            positive(finish.map_id) &&
            positive(finish.finished_at) &&
            uint(finish.score),
        'Invalid accepted playable completion source',
        ErrorCode.GameConfig,
    )
    const old = progress(state),
        key = `${finish.map_id}:${row.id}`,
        previous = old.entries[key],
        thresholds = starThresholds(row),
        starResult = thresholds && {
            stars: thresholds.filter((threshold) => finish.score >= threshold).length,
            score: finish.score,
            thresholds,
            time: finish.finished_at,
        }
    // Preserve the source's original type rather than reclassifying old facts
    // when a future table reuses an identity. Unknown star history stays absent.
    if (
        previous &&
        (previous.type !== row.type ||
            !starResult ||
            (previous.star_result && previous.star_result.stars >= starResult.stars))
    )
        return false
    ensure(old.revision < 0xffffffff, 'Playable completion revision exhausted', ErrorCode.GameConfig)
    markAchievementSource(state, 'playable-completion')
    markAchievementSource(state, 'scene-playables')
    markAchievementSource(state, 'playable-star')
    state.playableCompletionProgress = {
        version: 1,
        revision: old.revision + 1,
        entries: {
            ...old.entries,
            [key]: {
                ...(previous ?? {
                    map_id: finish.map_id,
                    play_id: row.id,
                    type: row.type,
                    finished_at: finish.finished_at,
                }),
                ...(starResult ? { star_result: starResult } : {}),
            },
        },
    }
    return true
}
export function playableCompletionValue(tables, state, tokens, facts = new Map()) {
    if (!playableCompletionRule(tables, tokens)) return null
    const key = 'committed-playable-completion-types'
    if (!facts.has(key)) facts.set(key, new Set(Object.values(progress(state).entries).map((r) => r.type)))
    return Number(facts.get(key).has(tokens[2]))
}
export function scenePlayableCompletionValue(tables, state, tokens, facts = new Map()) {
    if (!scenePlayableCompletionRule(tables, tokens)) return null
    const key = 'committed-playable-completion-identities'
    if (!facts.has(key))
        facts.set(key, new Map(Object.entries(progress(state).entries).map(([id, row]) => [id, row.type])))
    const completed = facts.get(key)
    return Number(
        scenePlayableCompletionTargets(tables, tokens[1], tokens[2]).every(
            (id) => completed.get(`${tokens[1]}:${id}`) === tokens[2],
        ),
    )
}
export function playableStarRule(tables, tokens) {
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 3 ||
        !tokens.every(positive) ||
        tokens[0] !== 15030 ||
        tokens[2] > 3 ||
        tables.find('common_condition', 15030)?.name !== 'BigWorldPlayAbleStar'
    )
        return false
    if (!starModels.has(tables))
        starModels.set(
            tables,
            new Set(
                tables
                    .get('playable')
                    .filter((r) => tables.find('playable_type', r.type) && starThresholds(r))
                    .map((r) => r.type),
            ),
        )
    return starModels.get(tables).has(tokens[1])
}
// Task refreshes can revisit the same committed ledger on successive requests.
// Only fully immutable snapshots may share the best score index across calls.
const bestStars = new WeakMap()
export function playableStarValue(tables, state, tokens, facts = new Map()) {
    if (!playableStarRule(tables, tokens)) return null
    const key = 'committed-playable-best-stars'
    if (!facts.has(key)) {
        const root = state.playableCompletionProgress
        let best = bestStars.get(root)
        if (!best) {
            const entries = progress(state).entries
            let immutable = !!root && Object.isFrozen(root) && Object.isFrozen(entries)
            best = new Map()
            for (const row of Object.values(entries)) {
                const result = row.star_result
                immutable &&=
                    Object.isFrozen(row) && (!result || (Object.isFrozen(result) && Object.isFrozen(result.thresholds)))
                if (result) best.set(row.type, Math.max(best.get(row.type) ?? 0, result.stars))
            }
            if (immutable) bestStars.set(root, best)
        }
        facts.set(key, best)
    }
    return facts.get(key).get(tokens[1]) ?? 0
}
export function compilePlayableCompletionConjunction(tables, ast, param) {
    if (ast?.type !== 'and' || !uint(param) || param < 2 || param > 32) return null
    const pending = [ast],
        leaves = []
    let nodes = 0
    while (pending.length) {
        const node = pending.pop()
        if (++nodes > 63) return null
        if (node?.type === 'and') pending.push(node.right, node.left)
        else if (node?.type === 'leaf' && playableCompletionRule(tables, node.tokens)) leaves.push(node.tokens)
        else return null
    }
    if (leaves.length !== param || new Set(leaves.map((p) => p[2])).size !== leaves.length) return null
    return { leaves }
}
export function playableCompletionConjunctionCounts(tables, state, rule, facts = new Map()) {
    return rule.leaves.map((tokens) => playableCompletionValue(tables, state, tokens, facts))
}
