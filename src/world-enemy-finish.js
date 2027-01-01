import { combatEntityView } from './combat-enemy-lifecycle.js'
import { currentCaptureResult } from './pet-capture-scope.js'
import { worldView } from './world-object-draft.js'

// WMCT_BATTLE_FINISH updates the existing group. The client indexes the
// sparse monster list by original slot, independently of visible enemies.
// Never store this projection over the habitat declaration/respawn owner.
export function publishWorldEnemyFinish(c, source, id, before = false) {
    const { state } = c
    const { root, members, packIds, row } = source
    const map = state.world.map_id,
        battle = state.combat
    const activation = battle?.enemyActivations?.[root]
    if (
        battle?.map_id !== map ||
        row.cityId !== map ||
        !activation?.active ||
        !members.includes(id) ||
        activation.packIds.length !== packIds.length ||
        packIds.some((pack, i) => pack !== activation.packIds[i])
    )
        return
    const key = map + ':' + row.id,
        record = worldView(state)?.[key]
    const timer = state.worldEnemyRespawns?.entries?.[key]
    if (
        timer &&
        (timer.death_generation !== activation.generation ||
            timer.death_scope !== activation.scopeKey ||
            timer.signature !== source.signature ||
            timer.due <= c.now ||
            record?.active !== false ||
            record.next_time !== timer.due)
    )
        return
    // Calendar spawns keep a per-cycle retirement instead of a seconds timer.
    const retiredGroup =
        !!timer ||
        source.retired === true ||
        (source.rule.type === 5 && record?.active === false && record.claims?.weekly_rare_kibo?.retired === true)
    if (!retiredGroup && record?.active === false) return
    const random = source.spawner.objectType === 51
    const field = random ? 'random_battle_group' : 'battle_group'
    const prior = record?.expand_data?.[field]
    const living = []
    const monsters = members.map((member, slot) => {
        const life = combatEntityView(battle, member)
        const retired = life?.captured
            ? life.catch_finished && currentCaptureResult(state, member)
            : life?.hp === 0 && life.alive_state === 1
        if (!retired || life.pack_id !== packIds[slot]) {
            living.push(slot)
            return {}
        }
        return { id: life.config_id, level: life.level, hp: 0, sp: life.sp ?? 0, time: life.updated_at }
    })
    // Another member may still be in its catch animation. Its callback
    // publishes the final inactive edge, even if callbacks arrive out of order.
    if (retiredGroup && living.length) return
    const group = c.tables.find('world_enemy_group', source.groupId)
    const selected = prior?.world_indexes
    const visible = selected?.length
        ? selected.filter((slot) => living.includes(slot))
        : living.slice(0, group.displayCount)
    // The final command retains the last visible slot. The active/complete
    // flags remove the group. A null list is rejected by RandomEnemyGroupSync.
    const indexes = visible.length ? visible : [living[0] ?? members.indexOf(id)]
    const obj = {
        obj_id: row.id,
        active: !retiredGroup,
        complete: retiredGroup,
        time: timer?.death_time ?? c.now,
        next_time: timer?.due ?? record?.next_time ?? 0,
        expand_data: {
            ...(record?.expand_data?.dynamic_obj ? { dynamic_obj: record.expand_data.dynamic_obj } : {}),
            [field]: { ...prior, monsters, world_indexes: indexes },
        },
    }
    const packet = { cmd: 4, creator_id: c.id, map_id: map, map_info: { creator_id: c.id, map_id: map, objs: [obj] } }
    if (c.pushWorldObjects) c.pushWorldObjects(packet, { before })
    else (before ? c.pushBefore : c.push)('CSProtoWorldMapSync', packet)
    if (before && retiredGroup) c.pushBefore('CSProtoHatredResetSync', { is_player: false, obj_id: root })
}
