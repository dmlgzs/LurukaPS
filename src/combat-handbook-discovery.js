import policy from '../configs/combat-handbook-discovery.json' with { type: 'json' }
import { enemyBasePetId } from './world-enemy-appearance.js'
import { enemyCamp } from './enemy-state.js'
import { worldEnemySourceAvailable } from './world-object-aoi.js'
import { handbookPlan, petHandbookSnapshot } from './pet-handbook.js'
import { refreshCardStats } from './player-card-stats.js'
import { PetAcquisitionSource } from './pet-acquisition-context.js'
import { readDraftField } from './dirty-rows.js'

function eligibleScene(tables, state) {
    const map = state.world.map_id
    if (state.sharedTeamRun || state.combat?.npcDuel) return false
    if (tables.find('world_city', map)?.type === 1) return policy.world
    if (!policy.soloDungeon || tables.find('dungeon_scene', map)?.mapId !== map) return false
    return [state.storyCampaign, state.entrust?.run, state.cultTrial, state.abyssRun, state.multiCampaign].some(
        (run) => run?.map_id === map,
    )
}

// Discovery has no acquisition event, specimen, report payout or survey increment.
// The fast combat draft borrows both branches: replace each only on a real first sighting.
export function discoverBattlePets(c, hostiles) {
    const { state, tables } = c
    if (!hostiles.length || !policy.userApproved || !eligibleScene(tables, state)) return
    const book = readDraftField(state, 'petHandbook') ?? {}
    let added
    for (const { guid, enemy } of hostiles) {
        const config = tables.find('enemy', enemy.config_id)
        if (!config?.petId || ![5, 30].includes(config.petCategory)) continue
        const id = enemyBasePetId(tables, config)
        if (!id || book[id] || added?.has(id) || state.recordPets?.includes(id)) continue
        const plan = handbookPlan(tables, id)
        if (!plan || enemyCamp(enemy, tables.find('enemy_pack', enemy.pack_id)) !== 1) continue
        if (!worldEnemySourceAvailable({ ...c, combatSessionId: c.combatSessionId ?? c.connectionKey }, guid, enemy))
            continue
        added ??= new Map()
        added.set(id, {
            pet_id: id,
            had: false,
            source: PetAcquisitionSource.MonsterSurvey,
            lv: 1,
            exp: 0,
            rewarded_lv: 1,
            obtain_count: 0,
            survey_count: 0,
            report_reward_times: 0,
            tasks: plan.chains.map((chain) => ({ task_id: chain[0].id, count: 0, complete: false })),
            completed_tasks: [],
            colors: [],
            colorfuls: [],
            selected_colorful: 0,
            total_exp: 0,
            max_level: 0,
            max_talent: 0,
            max_favor: 0,
        })
    }
    if (!added) return
    state.petHandbook = { ...book, ...Object.fromEntries(added) }
    c.push('CSProtoPetHandbookInfoSync', petHandbookSnapshot(state, added.keys(), tables))
    state.player = { ...state.player, basic_info: { ...state.player.basic_info } }
    if (refreshCardStats(tables, state, { pets: true, points: false, heroes: false }))
        c.push('CSProtoSyncPlayerData', { basic_info: { stand_plates: state.player.basic_info.stand_plates } })
}
