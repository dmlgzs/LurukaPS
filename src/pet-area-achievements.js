import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { currentPetExplorationMissions } from './pet-exploration.js'
import { matchesExplorationRegion } from './exploration-progress.js'
import policy from '../configs/pet-area-achievement-policy.json' with { type: 'json' }
import { readDraftField } from './dirty-rows.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    models = new WeakMap()
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    ensure(
        policy.version === 1 &&
            policy.userApproved === true &&
            policy.officiallyVerified === false &&
            policy.source === 'completed-pet-exploration-missions' &&
            JSON.stringify(policy.missionTypes) === '[5,9]' &&
            policy.zeroArea === 'all-pet-missions-in-map' &&
            policy.inventoryBackfill === false &&
            tables.find('common_condition', 16014)?.name === 'CatchKiboSquare',
        'Pet-area achievement model is unavailable',
        ErrorCode.GameConfig,
    )
    const definitions = new Map(tables.get('explore').map((r) => [r.id, r])),
        missions = []
    for (const rule of currentPetExplorationMissions(tables)) {
        const row = definitions.get(rule.id)
        if (!policy.missionTypes.includes(row.exploreType)) continue
        ensure(
            uint(row.regionid) &&
                row.regionid > 0 &&
                uint(row.areaid) &&
                row.areaid > 0 &&
                matchesExplorationRegion(tables, row, tables.find('world_area', row.areaid)?.sceneId),
            'Pet-area exploration identity is invalid',
            ErrorCode.GameConfig,
        )
        missions.push({ ...rule, map: row.regionid, area: row.areaid })
    }
    const result = { missions, ids: new Set(missions.map((r) => r.id)), scopes: new Map() }
    models.set(tables, result)
    return result
}
function scope(tables, tokens) {
    if (
        !Array.isArray(tokens) ||
        tokens.length !== 3 ||
        tokens[0] !== 16014 ||
        !uint(tokens[1]) ||
        !uint(tokens[2]) ||
        !tokens[2]
    )
        return null
    const [kind, area, map] = tokens,
        source = model(tables),
        key = `${map}:${area}`
    if (!source.scopes.has(key))
        source.scopes.set(
            key,
            source.missions.filter((r) => r.map === map && (!area || r.area === area)),
        )
    const rows = source.scopes.get(key)
    return rows.length ? rows : null
}
export function petAreaAchievementRule(tables, tokens) {
    return !!scope(tables, tokens)
}
export function petAreaAchievementValue(tables, state, tokens, facts = new Map()) {
    const rows = scope(tables, tokens)
    if (!rows) return null
    const key = 'completed-pet-area-exploration',
        source = model(tables)
    if (!facts.has(key)) {
        const saved = readDraftField(state, 'exploration')?.mission_info ?? [],
            completed = new Set(),
            seen = new Set()
        ensure(Array.isArray(saved), 'Pet-area exploration history is unavailable', ErrorCode.GameConfig)
        for (const row of saved) {
            if (!source.ids.has(row?.exploration_id)) continue
            ensure(
                !seen.has(row.exploration_id) && typeof (row.complete ?? false) === 'boolean' && uint(row.num ?? 0),
                'Pet-area exploration completion receipt is invalid',
                ErrorCode.GameConfig,
            )
            seen.add(row.exploration_id)
            if (row.complete === true) completed.add(row.exploration_id)
        }
        facts.set(key, completed)
    }
    return Number(rows.every((r) => facts.get(key).has(r.id)))
}
