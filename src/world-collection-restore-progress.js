import policy from '../configs/world-collection-restore-policy.json' with { type: 'json' }
import { WorldObjectCatalog } from './world-objects.js'
import { repairedWorldCollectionFacts } from './world-collection-progress.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
ensure(
    policy.version === 1 &&
        policy.condition === 13106 &&
        policy.predicateName === 'RestoreBuildingTypeInCertain' &&
        policy.objectType === 302 &&
        policy.source === 'configured-world-collection-repaired-state' &&
        policy.targetModel === 'complete-current-scene-working-point-pool',
    'World collection restore policy is unavailable',
    ErrorCode.GameConfig,
)
const models = new WeakMap(),
    warnings = new Set()
function pool(tables, scene) {
    let model = models.get(tables)
    if (!model) {
        model = {
            worlds: tables.get('home_collection_world'),
            domains: new Map(tables.get('domain').map((r) => [r.domainId, r])),
            objects: new WorldObjectCatalog(tables),
            scenes: new Map(),
        }
        models.set(tables, model)
    }
    if (model.scenes.has(scene)) return model.scenes.get(scene)
    const ids = new Set(),
        objectIds = new Set()
    for (const row of model.worlds) {
        if (model.domains.get(row.domainId)?.sceneId !== scene || row.type !== 1) continue
        const object = model.objects.find('worldmap_' + scene, row.worldMapObjectUnfixed),
            spawner = object && model.objects.find('world_spawner', object.spawnerId)
        if (
            !positive(row.id) ||
            ids.has(row.id) ||
            !positive(row.worldMapObjectUnfixed) ||
            objectIds.has(row.worldMapObjectUnfixed) ||
            object?.cityId !== scene ||
            spawner?.objectType !== policy.objectType
        ) {
            model.scenes.set(scene, null)
            const key = `${scene}:unproven-working-point-pool`
            if (!warnings.has(key)) {
                warnings.add(key)
                if (warnings.size > 128) warnings.delete(warnings.values().next().value)
                console.warn(
                    '[world-collection-restore]',
                    JSON.stringify({ scene, reason: 'unproven-working-point-pool' }),
                )
            }
            return null
        }
        ids.add(row.id)
        objectIds.add(row.worldMapObjectUnfixed)
    }
    model.scenes.set(scene, ids)
    return ids
}
export function worldCollectionRestoreRule(tables, tokens) {
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 4 ||
        tokens[0] !== policy.condition ||
        !positive(tokens[1]) ||
        tokens[2] !== policy.objectType ||
        !positive(tokens[3]) ||
        tables.find('common_condition', policy.condition)?.name !== policy.predicateName
    )
        return false
    // The text is "all" facilities. A changed/missing pool must be reviewed,
    // not silently treated as a smaller empty set or an old frozen roster.
    return pool(tables, tokens[1])?.size === tokens[3]
}
export function worldCollectionRestoreValue(tables, state, tokens, facts = new Map()) {
    if (!worldCollectionRestoreRule(tables, tokens)) return null
    const key = 'world-collection-restore-repaired-facts',
        ids = pool(tables, tokens[1])
    if (!facts.has(key)) facts.set(key, repairedWorldCollectionFacts(tables, state))
    return facts.get(key).filter((row) => row.sceneId === tokens[1] && ids.has(row.worldId)).length
}
