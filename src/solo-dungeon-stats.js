import { currentMapFormation, currentMapPet } from './current-map-member.js'
import { soloDungeonMember } from './current-map-attributes.js'
import { registeredWorldSummonChain } from './damage-owner.js'
import { getEntrustCatalog } from './entrust.js'
import { materialStoryPending } from './multiple-material-story.js'
import { campaignEnemySlots } from './campaign-stage-plan.js'
import { combatEntityView } from './combat-enemy-lifecycle.js'
import policy from '../configs/solo-dungeon-stats.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// 9608 is also sent by the solo type-12 settlement screen. Keep the binding
// with this attempt, so a reconnect or a later team edit cannot relabel damage.
function roster(state) {
    const { heroes, slots } = currentMapFormation(state)
    return heroes.map((hero, i) => {
        const pet = currentMapPet(state, slots[i])
        return {
            hero_info: { guid: hero.guid, config_id: hero.conf_id, level: hero.hero_lv },
            ...(pet
                ? {
                      kibo_info: {
                          guid: pet.guid,
                          config_id: pet.config_id,
                          level: pet.lv,
                          ...(pet.pet_name ? { pet_name: pet.pet_name } : {}),
                      },
                  }
                : {}),
        }
    })
}
export function beginSoloStats(state, run) {
    if (soloDungeonMember(state)) run.detailed_stats = roster(state)
}

export function dungeonDetailedStats(c) {
    const run = c.state.entrust?.run
    ensure(!c.state.sharedTeamRun, 'Shared dungeon statistics are unavailable', ErrorCode.FunctionClosed)
    ensure(
        run && ['weekly', 'material', 'crisis'].includes(run.kind),
        'No active multi dungeon',
        ErrorCode.NotInMultiCampaign,
    )
    ensure(run.map_id === c.state.world.map_id, 'Dungeon statistics belong to another scene', ErrorCode.NotInDungeonMap)
    ensure([2, 3, 4].includes(run.status), 'Dungeon statistics no longer active', ErrorCode.DungeonNotIn)
    const basic = c.state.player.basic_info
    // Legacy runs have no per-actor history. Never distribute the 9590 total.
    const heros = run.detailed_stats ?? roster(c.state)
    ensure(Array.isArray(heros) && heros.length > 0, 'Invalid dungeon statistics roster', ErrorCode.GameConfig)
    return {
        info: [
            {
                player_id: c.id,
                player_name: Buffer.from(basic.name ?? '', 'base64').toString('utf8'),
                player_level: String(basic.lv),
                heros,
            },
        ],
    }
}

// A boss may be preloaded while minions or an intro still own the stage.
function inBossFight(c, run) {
    if (policy.bossHealing !== 'active-boss-stage' || !run.battle_start_time || materialStoryPending(run)) return false
    // Reuse the resolved boss instead of rebuilding the crisis blueprint on every heal.
    const story = run.materialStory
    let row
    if (story?.boss_id && story.boss_index) {
        if (run.stage_index !== story.boss_index || story.phase !== 'done') return false
        row = c.tables.find('worldmap_' + run.map_id, story.boss_id)
    } else {
        const stage = getEntrustCatalog(c.tables)
            .stages(run.entrust_id, run.kind)
            .find((entry) => entry.index === run.stage_index)
        if (stage && [50, 51, 53].includes(stage.type)) row = stage.row
    }
    if (!row) return false
    return campaignEnemySlots(c.tables, row).some(({ uuid, pack }) => {
        const target = combatEntityView(c.state.combat, uuid)
        return target?.pack_id === pack && target.hp > 0 && isDungeonBoss(c.tables, target)
    })
}
export function isDungeonBoss(tables, actor, pack = actor && tables.find('enemy_pack', actor.pack_id)) {
    return (
        !!pack &&
        pack.ECampType !== 2 &&
        pack.specialCreateType !== 1 &&
        tables.find('enemy', actor.config_id)?.enemyType === 1
    )
}

// LOCAL: count effective HP deltas only. The accepted combat path already
// handled invulnerability, damage floors, duplicate indexes and overkill.
export function soloStatsRecorder(c, run) {
    if (!run || c.sharedBattle || !soloDungeonMember(c.state)) return
    let actors
    function add(id, key, amount, boss) {
        if (!amount || !id || id === '0') return
        if (!actors) {
            // Combat drafts borrow nested objects. Detach only this attempt's
            // at most three pairs once, on the first actual HP change.
            const rows = run.detailed_stats ?? roster(c.state)
            actors = new Map()
            const copy = (row) => {
                const actor = { ...row }
                actors.set(actor.guid, actor)
                return actor
            }
            run.detailed_stats = rows.map((row) => ({
                hero_info: copy(row.hero_info),
                ...(row.kibo_info ? { kibo_info: copy(row.kibo_info) } : {}),
            }))
        }
        const actor = actors.get(id) ?? actors.get(registeredWorldSummonChain(c, id)?.owner)
        if (!actor) return
        actor[key] = String(BigInt(actor[key] ?? 0) + BigInt(amount))
        if (boss) {
            const field = 'boss_' + key
            actor[field] = String(BigInt(actor[field] ?? 0) + BigInt(amount))
        }
    }
    return {
        damage(source, lost, boss) {
            add(source, 'dmg', lost, boss)
        },
        friendly(target, from, delta, source) {
            if (delta < 0) {
                add(target, 'take_dmg', -delta, isDungeonBoss(c.tables, source))
            } else if (delta > 0) {
                add(from, 'heal', delta, inBossFight(c, run))
            }
        },
    }
}
