import { enemyDefinition } from './enemy-state.js'
import { enemyHpView } from './enemy-hp-phases.js'
import { combatEnemyRoot } from './combat-enemy-lifecycle.js'

export function enemyWireHp(c, id, hp, knownDefinition) {
    if (c.sharedBattle || c.state.sharedTeamRun) return { hp }
    const cached = c.state.combat?.entities?.[id],
        definition = cached?.hp_phases
            ? cached
            : (knownDefinition ?? (c.tables ? enemyDefinition(c.tables, c.state, id, c.fixedSpawns) : null))
    return enemyHpView(definition, hp)
}

export function enemyPhaseInfo(c, id, hp, from = '0') {
    return phaseInfo(id, enemyWireHp(c, id, hp), from)
}
function phaseInfo(id, view, from) {
    return view.phase === undefined
        ? undefined
        : { uuid: id, phase: view.phase, base_hp: view.max_hp, extra_hp: 0, max_hp: view.max_hp, from_id: from }
}

// Keep aggregate producer rows untouched: scene snapshot pairing compares
// those rows before emission.10010 replaces the phase base and clears native
// prediction indexes, so publish it only on initialization or a real edge.
export function pushEnemyBattleInfo(c, value, { before = false, transitions, definitions } = {}) {
    const push = before ? c.pushBefore : c.push,
        battle = c.state.combat,
        phases = []
    let singlePhase
    const infos = value.infos.map((info) => {
        if (info.hp === undefined) return info
        // A scene publisher can pass the definitions it just validated while
        // collecting this synchronous batch, avoiding a second source walk.
        const view = enemyWireHp(c, info.uuid, info.hp, definitions?.get(info.uuid))
        const phase = phaseInfo(info.uuid, view, transitions?.get(info.uuid) ?? '0')
        if (!phase) return info
        if (value.infos.length === 1) singlePhase = phase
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
        return { ...info, hp: view.hp }
    })
    if (phases.length) push('CSProtoObjBattlePhaseInfoSync', { infos: phases })
    push('CSProtoObjBattleInfoSync', { ...value, infos })
    // An appearance immediately following this publication uses the same
    // phase even when the prior transition notice was already sent.
    if (singlePhase) return { phase: singlePhase, hp: infos[0].hp }
}
