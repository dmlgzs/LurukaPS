import { currentMapFormation } from './current-map-member.js'
import { sharedHeroModules, heroBattleLimits } from './battle.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { readFormationManager } from './trial-actors.js'
import { ErrorCode } from './error-codes.js'
import { ensure, GameError } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

// Current UpdateTeamArr060015c4 changes MainHeroId from every attribute row.
// Publish the actual current control once per member,not every formation hero.
export function currentMapMemberAttribute(tables, state, playerId) {
    ensure(uint(playerId) && playerId > 0, 'Map member identity is malformed', ErrorCode.GameConfig)
    const { control } = currentMapFormation(state),
        rows = (state.player.heros_info.battle_infos ?? []).filter(
            (row) => String(row.hero_id) === String(control.guid),
        )
    ensure(
        uint(control.conf_id) && control.conf_id > 0,
        'Map member control config identity is malformed',
        ErrorCode.GameConfig,
    )
    ensure(rows.length === 1, 'Map member control battle state is unavailable or duplicated', ErrorCode.GameConfig)
    const saved = rows[0]
    ensure(
        uint(saved.hp) && uint(saved.sp) && uint(saved.alive_state),
        'Map member control vitals are malformed',
        ErrorCode.GameConfig,
    )
    let limits
    try {
        limits = heroBattleLimits(sharedHeroModules(tables, state, control))
    } catch (error) {
        if (error instanceof GameError) throw error
        throw new GameError(`Map member battle attributes unavailable: ${error.message}`, ErrorCode.GameConfig)
    }
    // Mirror the existing refreshBattleState upper-bound normalization without
    // mutating a borrowed peer or refilling its saved HP/SP.
    return {
        player_id: playerId,
        hero_id: control.conf_id,
        hp: Math.min(saved.hp, limits.hp),
        max_hp: limits.hp,
        sp: Math.min(saved.sp, limits.sp),
        max_sp: limits.sp,
        alive_state: saved.alive_state,
    }
}

// 9510 also uses the type-12 manager in solo play. Shared rooms own their
// member list separately. Never carry the outgoing actor across a restart.
export function soloDungeonMember(state) {
    const run = readDraftField(state, 'entrust')?.run
    if (
        !run ||
        run.map_id !== state.world.map_id ||
        state.sharedTeamRun ||
        (run.kind !== 'material' && run.kind !== 'weekly' && run.kind !== 'crisis')
    )
        return
    return run
}

// Only copy scalars. A handler can mutate the current battle row in place.
export function soloMemberBefore(state) {
    const run = soloDungeonMember(state)
    if (!run) return
    const manager = readFormationManager(state)
    const control = manager?.groups.find((g) => g.id === manager.cur_group)?.control
    if (!control) return
    const rows = readDraftField(readDraftBranch(state.player, 'heros_info'), 'battle_infos')
    const row = rows?.find((h) => h.hero_id === control)
    if (row) return { instance: run.instance_id, control, hp: row.hp, sp: row.sp, alive: row.alive_state }
}

export function publishSoloMemberChange(c, before) {
    if (!before) return
    const after = soloMemberBefore(c.state)
    if (!after || after.instance !== before.instance) return
    if (
        after.control === before.control &&
        after.hp === before.hp &&
        after.sp === before.sp &&
        after.alive === before.alive
    )
        return
    const id = c.id ?? readDraftField(c.state.player, 'basic_info').id
    c.push('CSProtoMultiCampaignMemberAttrSync', currentMapMemberAttribute(c.tables, c.state, id))
}
