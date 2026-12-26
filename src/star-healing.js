import policy from '../configs/star-healing-policy.json' with { type: 'json' }
import { heroBattleLimits, heroModules } from './battle.js'
import { readFormationManager } from './trial-actors.js'
import { permanentHeroFavorRecords } from './hero-favor-ownership.js'
import { observeAcceptedHeroVitals } from './medicine-state.js'

const catalogues = new WeakMap()
function settings(tables) {
    if (!policy.enabled) return null
    if (catalogues.has(tables)) return catalogues.get(tables)
    const values = new Map(tables.get('game').map((row) => [row.title, Number(row.value)]))
    const initial = values.get('CHARGE_ACCOUNT_INITAIL') / policy.initialScale
    const cap = values.get('MAX_CHARGE_SATIETY_VALUE')
    const delay = values.get('CHARGE_SATIETY_CHECK_DELAY')
    const frequency = values.get('CHARGE_SATIETY_RECOVER_FREQUENCY')
    const tiers = tables.get('charge_satiety').filter((row) => {
        const [min, max] = String(row.interval).split('|').map(Number)
        return min <= initial && initial <= max
    })
    const amplitude = tiers[0]?.amplitude
    let model = null
    if (
        tiers.length === 1 &&
        [initial, cap, delay, frequency, amplitude].every(Number.isSafeInteger) &&
        initial >= 0 &&
        initial <= cap &&
        delay >= 0 &&
        frequency > 0 &&
        amplitude > 0 &&
        amplitude <= 10000
    ) {
        model = { initial, firstMs: (delay + frequency) * 1000, intervalMs: frequency * 1000, amplitude }
    } else console.warn('[star-healing] No valid charge settings for current catalogue')
    catalogues.set(tables, model)
    return model
}

export function starHealingSnapshot(tables) {
    const model = settings(tables)
    return model ? { cur_value: model.initial } : null
}

function eligible(tables, state) {
    const city = tables.find('world_city', state.world.map_id)
    return (
        city?.charge === 0 && (!policy.worldOnly || city.type === 1) && !state.sharedTeamRun && !state.combat?.npcDuel
    )
}

// Use the same pause-aware clock and fight relation as natural SP. Ordinary
// hits only compare flags. A repeated reset cannot postpone the first pulse.
export function observeStarHealing(c, battle, inBattle) {
    if (inBattle) {
        if (battle.starHealAt !== undefined) delete battle.starHealAt
    } else if (battle.energyRecoverActive && eligible(c.tables, c.state)) {
        const model = settings(c.tables)
        if (model) battle.starHealAt = (battle.energyLocalTimeMs ?? 0) + model.firstMs
    }
}
export function tickStarHealing(c) {
    const { state, tables } = c,
        battle = state.combat
    const local = battle.energyLocalTimeMs ?? 0
    if (!battle.energyLocalRunning || !(battle.starHealAt <= local)) return
    delete battle.starHealAt
    const model = settings(tables)
    if (!model || !eligible(tables, state)) return
    const manager = readFormationManager(state)
    const formation = manager?.groups.find((g) => g.id === manager.cur_group)
    if (!formation) return
    const ids = new Set(formation.heros.map((s) => String(s.hero_id)))
    const infos = [],
        effects = []
    for (const { actor, id } of permanentHeroFavorRecords(tables, state)) {
        if (!ids.has(id)) continue
        const saved = state.player.heros_info.battle_infos.find((row) => String(row.hero_id) === id)
        if (!saved || saved.alive_state !== 0 || !(saved.hp > 0)) continue
        const max = heroBattleLimits(heroModules(tables, state, actor, true)).hp
        if (saved.hp >= max) continue
        const gain = Math.min(max - saved.hp, Math.max(1, Math.floor((max * model.amplitude) / 10000)))
        saved.hp += gain
        observeAcceptedHeroVitals(state, id, saved, 'accepted-world-star-healing', c.now)
        infos.push({ uuid: id, hp: saved.hp, sp: saved.sp, alive_state: 0, reason: 5 })
        effects.push({ hero_id: id, cur_hp: saved.hp, add_hp: gain })
        if (saved.hp < max) battle.starHealAt = local + model.intervalMs
    }
    if (!infos.length) return
    // The Lua 5986 consumer only plays the effect. Publish real HP and
    // unchanged SP first, using HBISR_FSM_FIGHT_TO_NORMAL.
    c.push('CSProtoObjBattleInfoSync', { infos })
    for (const effect of effects) c.push('CSProtoChargeHpSync', effect)
}
