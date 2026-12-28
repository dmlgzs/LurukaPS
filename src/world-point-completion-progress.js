import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { currentWorldPointCatalogue } from './world-point-catalogue.js'

const models = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const markerKinds = new Map([
    [15029, 2],
    [16038, 44],
])
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    ensure(
        tables.find('common_condition', 15029)?.name === 'SceneActivationPoint' &&
            tables.find('common_condition', 16038)?.name === 'BigWorldSmallPoint',
        'World point completion condition changed',
        ErrorCode.GameConfig,
    )
    const catalogue = currentWorldPointCatalogue(tables),
        groups = new Map()
    for (const binding of catalogue.bindings) {
        const key = `${binding.mapId}:${binding.markType}`
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(binding)
    }
    const result = { bindings: catalogue.bindings, groups, signatures: new WeakMap() }
    models.set(tables, result)
    return result
}
function unlockedPoints(state) {
    const points = (state.world && readDraftField(state.world, 'points')) ?? []
    ensure(
        Array.isArray(points) && points.every(positive),
        'Malformed unlocked point completion source',
        ErrorCode.GameConfig,
    )
    return new Set(points)
}
export function worldPointCompletionRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens.every(positive) &&
        markerKinds.has(tokens[0]) &&
        model(tables).groups.has(`${tokens[1]}:${markerKinds.get(tokens[0])}`)
    )
}
export function worldPointCompletionSignature(tables, state) {
    const { bindings, signatures } = model(tables),
        points = state.world && readDraftField(state.world, 'points'),
        known = points && signatures.get(points)
    if (known) return known
    const owned = unlockedPoints(state),
        signature = bindings.map((row) => Number(!row.locked || owned.has(row.pointId))).join('')
    // A committed list is sealed; it changes only by being replaced.
    if (Object.isFrozen(points)) signatures.set(points, signature)
    return signature
}
export function worldPointCompletionValue(tables, state, tokens, facts = new Map()) {
    if (!worldPointCompletionRule(tables, tokens)) return null
    const key = 'current-world-point-unlocks'
    if (!facts.has(key)) facts.set(key, unlockedPoints(state))
    const owned = facts.get(key),
        rows = model(tables).groups.get(`${tokens[1]}:${markerKinds.get(tokens[0])}`)
    // sceneState.getPointIsUnlock includes table-default unlocked points.
    // Map-open/GM flags and interaction receipts cannot substitute for these
    // configured point identities; natural exploration has its own producer.
    return Number(rows.every((row) => !row.locked || owned.has(row.pointId)))
}
