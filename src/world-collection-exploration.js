import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { repairedWorldCollectionFacts } from './world-collection-progress.js'
import { completeExplorationMissions, matchesExplorationRegion } from './exploration-progress.js'

const catalogs = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    ensure(
        tables.find('common_condition', 13039)?.name === 'BuildResourceBuilding',
        'Resource exploration condition changed',
        ErrorCode.GameConfig,
    )
    const domains = new Map(tables.get('domain').map((r) => [r.domainId, r])),
        worlds = tables.get('home_collection_world'),
        rules = []
    for (const row of tables.get('explore')) {
        if (!String(row.condition).startsWith('13039|')) continue
        const parts = row.condition.split('|').map(Number)
        const [, scene, areaId, type, count] = parts,
            area = tables.find('world_area', areaId)
        ensure(
            parts.length === 5 &&
                parts.every(positive) &&
                matchesExplorationRegion(tables, row, scene) &&
                row.areaid === areaId &&
                area?.sceneId === scene,
            'Invalid resource exploration selectors',
            ErrorCode.GameConfig,
        )
        const members = worlds
            .filter(
                (w) =>
                    w.type === 1 &&
                    domains.get(w.domainId)?.sceneId === scene &&
                    w.areaID === areaId &&
                    w.collectionType === type,
            )
            .map((w) => w.id)
        ensure(
            members.length >= count && members.every(positive) && new Set(members).size === members.length,
            'Resource exploration has insufficient configured facilities',
            ErrorCode.GameConfig,
        )
        rules.push({ id: row.id, scene, areaId, type, count, members: new Set(members) })
    }
    catalogs.set(tables, rules)
    return rules
}

export function observeCollectionExploration(tables, state, now) {
    const repaired = repairedWorldCollectionFacts(tables, state),
        completed = []
    for (const rule of catalog(tables)) {
        const count = repaired.filter(
            (r) =>
                r.type === 1 &&
                r.sceneId === rule.scene &&
                r.areaId === rule.areaId &&
                r.collectionType === rule.type &&
                rule.members.has(r.worldId),
        ).length
        if (count >= rule.count) completed.push({ id: rule.id, num: rule.count })
    }
    return completeExplorationMissions(tables, state, now, completed)
}
