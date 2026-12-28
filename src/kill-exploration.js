import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { completeExplorationMissions } from './exploration-progress.js'

const catalogs = new WeakMap()
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    ensure(
        tables.find('common_condition', 12002)?.name === 'BigWorldKill',
        'Kill exploration condition changed',
        ErrorCode.GameConfig,
    )
    const rules = []
    for (const row of tables.get('explore')) {
        if (!String(row.condition).startsWith('12002|')) continue
        const p = row.condition.split('|').map(Number),
            enemy = tables.find('enemy', p[4])
        ensure(
            p.length === 6 &&
                p.every(uint) &&
                p[1] === 1 &&
                p[2] > 0 &&
                p[3] === 0 &&
                p[5] === 1 &&
                enemy?.enemyType === p[2],
            'Invalid current kill exploration rule',
            ErrorCode.GameConfig,
        )
        rules.push({ id: row.id, sceneType: p[1], enemyType: p[2], enemyId: p[4], map: row.regionid })
    }
    catalogs.set(tables, rules)
    return rules
}

// Called only by the existing accepted alive->dead hook, including its
// separately authorized scripted kills. Captures and arena actors are not kills.
export function recordExplorationKill(tables, state, entity, now) {
    if (
        !entity ||
        entity.hp !== 0 ||
        entity.alive_state !== 1 ||
        entity.captured ||
        state.sharedTeamRun ||
        state.combat?.map_id !== state.world.map_id
    )
        return false
    const pack = tables.find('enemy_pack', entity.pack_id),
        enemy = tables.find('enemy', entity.config_id),
        scene = tables.find('world_city', state.world.map_id)
    if (!enemy || entity.npc_duel || pack?.specialCreateType === 1 || pack?.ECampType === 2) return false
    const completed = catalog(tables)
        .filter((r) => r.sceneType === scene?.type && r.enemyType === enemy.enemyType && r.enemyId === enemy.id)
        .map((r) => ({ id: r.id, num: 1 }))
    if (!completed.length) return false
    const revision = state.explorationKillRevision ?? 0
    ensure(uint(revision) && revision < 0xffffffff, 'Invalid kill exploration revision', ErrorCode.GameConfig)
    if (!completeExplorationMissions(tables, state, now, completed)) return false
    state.explorationKillRevision = revision + 1
    return true
}

export function killExplorationSnapshot(tables, state) {
    const rules = catalog(tables),
        ids = new Set(rules.map((r) => r.id)),
        maps = new Set(rules.map((r) => r.map))
    return {
        map_info: state.exploration.map_info.filter((r) => maps.has(r.map_id)),
        mission_info: state.exploration.mission_info.filter((r) => ids.has(r.exploration_id)),
        login: false,
    }
}
