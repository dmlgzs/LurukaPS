import { chosenTrainerSkills } from './npc-kibo-trainer-skills.js'
import { invalidateTrackedHeroes } from './medicine-state.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { mainHeroConfigId } from './main-hero.js'
import { retireTrialActors, temporaryHeroes } from './trial-actors.js'
import { heroModules } from './battle.js'
import { arenaBaseProperties, arenaBasePropertyValue } from './npc-kibo-properties.js'
import policy from '../configs/npc-duel-trainer-vitals.json' with { type: 'json' }

// 10009 is a display projection only. Keep the complete 11801 attribute
// sum (including the soul and its modifiers) for the duel simulation.
export function arenaTrainerVitals(tables, info, actor) {
    let soulBase = 0n
    if (policy.excludeSoulBaseHp) {
        for (const module of actor.modules) {
            if (module.module_type !== 1) continue
            for (const sub of module.sub_modules)
                for (const attr of sub.attrs?.attrs ?? []) if (attr.attr_id === 5) soulBase += BigInt(attr.attr_val)
        }
    }
    const attrs = soulBase
        ? {
              attrs: info.attrs.attrs.map((row) =>
                  row.attr_id === 5 ? { ...row, attr_val: String(BigInt(row.attr_val) - soulBase) } : row,
              ),
          }
        : info.attrs
    const bases = arenaBaseProperties(tables, attrs)
    const hp = arenaBasePropertyValue(tables, bases, 5)
    const sp = Math.trunc(arenaBasePropertyValue(tables, bases, 6))
    ensure(Number.isSafeInteger(hp) && hp > 0 && hp <= 0xffffffff, 'Invalid arena trainer health', ErrorCode.GameConfig)
    ensure(
        Number.isSafeInteger(sp) && sp >= 0 && sp <= 0xffffffff,
        'Invalid arena trainer energy',
        ErrorCode.GameConfig,
    )
    return { hp, sp, alive_state: 0 }
}

export function arenaNpcUnitId(tables, duel) {
    const spawner = tables.find('world_spawner', duel.worldSpawnerId),
        unit = spawner && tables.find('unit', spawner.resourceId)
    ensure(unit, 'Arena NPC resource unit reference unavailable', ErrorCode.GameConfig)
    return unit.id
}

export function arenaTrainerInfo(tables, state, hero, selectedSkills, info = heroModules(tables, state, hero)) {
    const attrs = new Map(),
        skills = new Map()
    for (const module of info.modules)
        for (const sub of module.sub_modules) {
            for (const row of sub.attrs?.attrs ?? [])
                attrs.set(row.attr_id, (attrs.get(row.attr_id) ?? 0n) + BigInt(row.attr_val))
            for (const skill of sub.skills?.skills ?? []) skills.set(`${skill.skill_slot}:${skill.skill_id}`, skill)
        }
    for (const title of ['KIBO_DUEL_SUMMON_NORM_TIMELINE_SKILL', 'KIBO_DUEL_SUMMON_KEY_TIMELINE_SKILL']) {
        const id = Number(tables.get('game').find((row) => row.title === title)?.value)
        ensure(tables.find('skill', id), 'Arena summon presentation skill unavailable', ErrorCode.GameConfig)
        skills.set(`0:${id}`, { skill_slot: 0, skill_id: id, skill_lv: 1, type: 0 })
    }
    for (const skill of chosenTrainerSkills(selectedSkills)) skills.set(`${skill.skill_slot}:${skill.skill_id}`, skill)
    return {
        hero_guid: hero.guid,
        hero_conf_id: hero.conf_id,
        hero_lv: hero.hero_lv,
        hero_star: hero.hero_star,
        hero_grade: hero.hero_grade,
        attrs: {
            attrs: [...attrs]
                .sort((a, b) => a[0] - b[0])
                .map(([attr_id, value]) => ({ attr_id, attr_val: value.toString() })),
        },
        skills: [...skills.values()],
    }
}

export function arenaTrainer(tables, state, duel, formation) {
    if (!duel.trialRole) {
        const hero = state.player.heros_info.heros.find((hero) => hero.guid === formation?.hero)
        ensure(hero, 'Arena hero not owned')
        return hero
    }
    const row = tables.find('hero_interim', duel.trialRole)
    ensure(row && row.level > 0, 'Arena trial trainer configuration unavailable', ErrorCode.GameConfig)
    ensure(
        !row.accessorySet && !row.talentrune,
        'Arena trial trainer equipment not implemented',
        ErrorCode.FunctionClosed,
    )
    const configId =
        row.heroType === 1 && [mainHeroConfigId(tables, 1), mainHeroConfigId(tables, 2)].includes(row.heroId)
            ? mainHeroConfigId(tables, state.player.basic_info.wardrobe?.sex ?? state.player.basic_info.sex)
            : row.heroId
    ensure(tables.find('hero', configId), 'Arena trial trainer hero unavailable', ErrorCode.HeroNotExist)
    // Match the existing CBT3 trial actor layout: type5, hero_interim ID,
    // account. Never downgrade or rename the player's owned copy.
    return {
        guid: ((5n << 56n) | (BigInt(row.id) << 32n) | BigInt(state.player.basic_info.id)).toString(),
        conf_id: configId,
        hero_lv: row.level,
        hero_exp: 0,
        hero_rank: row.rank,
        hero_star: row.starLevel,
        hero_grade: row.gradeLevel,
        system_skill_levels: String(row.skilllevel).split('|').map(Number),
        trail: true,
        type: row.heroType,
        wguid: 0,
        pet_id: '0',
        trial_pet: '0',
        favorability_lv: 1,
    }
}

export function prepareArenaTrainer(tables, state, duel, formation) {
    const hero = arenaTrainer(tables, state, duel, formation)
    if (duel.trialRole) {
        const prior = state.npcArenaTrialTrainer
        if (!prior || prior.duel_id !== duel.id || prior.map_id !== state.world.map_id || prior.hero.guid !== hero.guid)
            invalidateTrackedHeroes(
                state,
                [hero.guid, ...(prior ? [prior.hero.guid] : [])],
                'arena-trainer-registration',
            )
        state.npcArenaTrialTrainer = { duel_id: duel.id, map_id: state.world.map_id, hero }
    } else clearArenaTrialTrainer(state)
    return hero
}

export function clearArenaTrialTrainer(state) {
    const trial = state.npcArenaTrialTrainer
    if (!trial) return false
    delete state.npcArenaTrialTrainer
    retireTrialActors(state, [trial.hero])
    const remaining = new Set(temporaryHeroes(state).map((hero) => hero.guid))
    state.player.heros_info.battle_infos = state.player.heros_info.battle_infos.filter(
        (info) => info.hero_id !== trial.hero.guid || remaining.has(info.hero_id),
    )
    return true
}

export function expireArenaTrialTrainer(state) {
    const trial = state.npcArenaTrialTrainer
    return !!trial && (trial.map_id !== state.world.map_id || trial.duel_id !== state.multiCampaign?.duel_id)
        ? clearArenaTrialTrainer(state)
        : false
}
