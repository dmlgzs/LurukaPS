import { enemyDefinition } from './enemy-state.js'
import { enemyHpView } from './enemy-hp-phases.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'

export function enemyWireHp(c, id, hp) {
    if (c.sharedBattle || c.state.sharedTeamRun) return { hp }
    const cached = c.state.combat?.entities?.[id],
        definition = cached?.hp_phases
            ? cached
            : c.tables
              ? enemyDefinition(c.tables, c.state, id, c.fixedSpawns)
              : null
    return enemyHpView(definition, hp)
}

export function enemyPhaseInfo(c, id, hp, from = '0') {
    const view = enemyWireHp(c, id, hp)
    return view.phase === undefined
        ? undefined
        : { uuid: id, phase: view.phase, base_hp: view.max_hp, extra_hp: 0, max_hp: view.max_hp, from_id: from }
}

// Keep aggregate producer rows untouched: scene snapshot pairing compares
// those rows before emission.10010 replaces the phase base and clears native
// prediction indexes, so publish it only on initialization or a real edge.
export function pushEnemyBattleInfo(c, value, { before = false, transitions } = {}) {
    const push = before ? c.pushBefore : c.push,
        battle = c.state.combat,
        phases = []
    const infos = value.infos.map((info) => {
        if (info.hp === undefined) return info
        const phase = enemyPhaseInfo(c, info.uuid, info.hp, transitions?.get(info.uuid) ?? '0')
        if (!phase) return info
        const activation = battle?.enemyActivations?.[combatEnemyRoot(info.uuid)],
            cached = battle?.entities?.[info.uuid],
            pack = activation?.packIds[Number((BigInt(info.uuid) >> 32n) & 0xffffffn)] ?? cached?.pack_id ?? '',
            key = `${battle?.map_id}:${battle?.runtimeEpoch}:${activation?.generation ?? 0}:${pack}:${phase.phase}:${phase.max_hp}`,
            initialize = info.alive_state === 0 && info.final_blow_guid === '0'
        if (initialize || battle.hpPhasePublications?.[info.uuid] !== key) {
            phases.push(phase)
            battle.hpPhasePublications = { ...battle.hpPhasePublications, [info.uuid]: key }
            const keys = Object.keys(battle.hpPhasePublications)
            if (keys.length > 8192) delete battle.hpPhasePublications[keys[0]]
        }
        return { ...info, hp: enemyWireHp(c, info.uuid, info.hp).hp }
    })
    if (phases.length) push('CSProtoObjBattlePhaseInfoSync', { infos: phases })
    push('CSProtoObjBattleInfoSync', { ...value, infos })
}
