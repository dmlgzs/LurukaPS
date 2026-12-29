import { combatEntityView } from './combat-enemy-lifecycle.js'
import { visibleEnemySlots } from './enemy-group-visibility.js'
import { worldView, putWorld } from './world-object-draft.js'

// 9103 BATTLE_FINISH preserves the original slot indices. Only dead
// members have a body on the wire; the saved roster stays complete.
export function publishPartialDungeonDeaths(c, run, objectIds, deaths) {
    if (!deaths?.size || !objectIds?.length) return
    const updates = []
    let scene
    for (const objectId of objectIds) {
        const key = run.map_id + ':' + objectId,
            record = worldView(c.state)?.[key],
            group = record?.expand_data?.battle_group
        if (!record?.active || record.complete || !group?.monsters?.some((m) => deaths.has(m.uid))) continue
        const states = Object.create(null)
        const monsters = group.monsters.map((m) => {
            const life = combatEntityView(c.state.combat, m.uid)
            if (!life || life.pack_id !== m.enemy_pack) return m
            states[m.uid] = life
            return m.hp === life.hp ? m : { ...m, hp: life.hp }
        })
        const world_indexes = visibleEnemySlots(monsters, states)
        const saved = putWorld(c.state, key, {
            ...record,
            expand_data: { ...record.expand_data, battle_group: { ...group, monsters, world_indexes } },
        })
        scene ??= run.scene_objects.slice()
        const index = scene.findIndex((o) => o.obj_id === objectId)
        if (index >= 0) {
            const { claims, ...wire } = saved
            scene[index] = wire
        }
        const sparse = monsters.map((m) => {
            const life = states[m.uid]
            return life?.hp === 0 && life.alive_state === 1
                ? { id: m.id, level: m.level, hp: 0, sp: life.sp ?? 0, time: life.updated_at ?? c.now }
                : {}
        })
        updates.push({
            obj_id: objectId,
            active: true,
            complete: false,
            time: c.now,
            next_time: 0,
            across_day: true,
            expand_data: { battle_group: { world_indexes, monsters: sparse } },
        })
    }
    if (!updates.length) return
    const packet = {
        cmd: 4,
        creator_id: c.id,
        map_id: run.map_id,
        map_info: { creator_id: c.id, map_id: run.map_id, objs: updates },
    }
    // HP was confirmed by combat. Partial retirement is not a scene reload.
    if (c.pushWorldObjects) c.pushWorldObjects(packet)
    else c.push('CSProtoWorldMapSync', packet)
    return scene
}
