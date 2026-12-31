import { editStatePath } from './borrowed-state.js'
import { recordActiveProgress } from './daily-active.js'
import { recordLevelUpSuccess } from './level-up-success.js'
import { markAchievementSource } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { maximumLevel, advanceLevel, applyPetExperience } from './handlers/progression.js'
import { heroFavorabilityPlan } from './hero-favorability.js'
import { petFavorConstant, petFavorPlan, applyPetFavorPlan, favorDay } from './pet-favor.js'
import { actorSlot, findActor } from './roster-index.js'
import { heroView, petView, managePets, hasPetDraft, editPet } from './roster-draft.js'
import { readFormationManager } from './trial-actors.js'
import { markHeroFavorLevelChange } from './hero-change-sources.js'

// Battle rewards share the material-upgrade curve but drop overflow at cap.
function gainExperience(rows, playerLevel, level, exp, amount) {
    if (!amount) return
    const cap = maximumLevel(rows, playerLevel)
    if (level >= cap) return
    const next = exp + amount
    ensure(
        Number.isSafeInteger(next) && exp >= 0 && next <= 0xffffffff,
        'Invalid battle experience',
        ErrorCode.GameConfig,
    )
    const result = advanceLevel(rows, level, exp, amount, cap)
    if (result.level === cap) result.exp = 0
    return result
}

// The daily combat allowance is independent of gifts and dungeon currency 4.
// Only a real combat credit creates this day marker. Old balances are untouched.
export function refreshFightFavor(tables, state, now) {
    if (state.fightFavorDay === undefined || state.fightFavorDay === favorDay(tables, now)) return []
    const reset = []
    // Open the managed roster before replacing its array. Otherwise a later
    // same-tick dorm reset would receive borrowed, frozen untouched heroes.
    const info = state.player.heros_info
    info.heros = info.heros.map((hero) => {
        if (!hero.fight_favorability_exp) return hero
        const next = { ...hero, fight_favorability_exp: 0 }
        reset.push(next)
        return next
    })
    delete state.fightFavorDay
    return reset
}

export function heroWithExperience(tables, state, hero, amount, actorIds) {
    const earned = gainExperience(
        tables.get('hero_level'),
        state.player.basic_info.lv,
        hero.hero_lv,
        hero.hero_exp ?? 0,
        amount,
    )
    if (!earned) return hero
    if (earned.level !== hero.hero_lv) {
        actorIds.add(hero.guid)
        markAchievementSource(state, 'shared-counter')
        markAchievementSource(state, 'hero-roster')
    }
    return { ...hero, hero_lv: earned.level, hero_exp: earned.exp }
}

// Only settled XP can satisfy HeroLevelUp. Attribute refreshes also include
// favor changes and bound pets, so they cannot serve as the upgrade count.
export function applyBattleHeroUpdates(c, update) {
    const info = c.state.player.heros_info
    let upgraded = 0,
        first,
        previous
    info.heros = info.heros.map((hero) => {
        const next = update(hero)
        if (
            next.hero_lv > hero.hero_lv &&
            !hero.trail &&
            !hero.trial &&
            !hero.is_trial &&
            !hero.abyss &&
            hero.type !== 2
        ) {
            upgraded++
            if (!first) {
                first = next
                previous = hero.hero_lv
            }
        }
        return next
    })
    if (!upgraded) return
    if (recordActiveProgress(c.tables, c.state, 15000, upgraded, c.now)) c.battleActiveChanged = true
    if (recordLevelUpSuccess(c.state, 'hero', first, previous, first.hero_lv)) c.battleHeroLevelChanged = true
}

export function grantBattleProgress(c, { petFavor, heroExp = 0, petExp = 0, heroFavor = 0 }) {
    const { tables, state, now } = c
    const manager = readFormationManager(state)
    const group = manager?.groups.find((row) => row.id === manager.cur_group)
    if (!group || manager.type !== 1) return
    const changedHeroes = new Map(),
        petPlans = new Map(),
        actorIds = new Set()
    if (heroFavor) for (const hero of refreshFightFavor(tables, state, now)) changedHeroes.set(hero.guid, hero)
    const heroes = heroView(state),
        roster = petView(state),
        playerLevel = state.player.basic_info.lv
    for (const { hero_id, pet_id } of group.heros) {
        const hero = findActor(heroes, hero_id)
        if (!hero || hero.trail || hero.trial || hero.abyss || hero.is_trial || hero.type === 2) continue
        if (heroExp || heroFavor) {
            let next = heroWithExperience(tables, state, hero, heroExp, actorIds)
            if (heroFavor && tables.find('hero', hero.conf_id)?.favor === 1) {
                const used = hero.fight_favorability_exp ?? 0
                ensure(Number.isSafeInteger(used) && used >= 0, 'Invalid combat favor allowance', ErrorCode.GameConfig)
                const amount = Math.min(heroFavor, petFavorConstant(tables, 'HERO_FAVORABILITY_MAX') - used)
                if (amount > 0) {
                    const plan = heroFavorabilityPlan(tables, state, hero_id, amount)
                    if (plan.applied) {
                        next = { ...next, ...plan.updates, fight_favorability_exp: used + plan.applied }
                        state.fightFavorDay = favorDay(tables, now)
                        if (
                            plan.level !== plan.beforeLevel &&
                            markHeroFavorLevelChange(tables, state, hero, plan.beforeLevel, plan.level)
                        )
                            actorIds.add(hero_id)
                        markAchievementSource(state, 'hero-favor')
                    }
                }
            }
            if (next !== hero) changedHeroes.set(hero_id, next)
        }
        if (
            !pet_id ||
            pet_id === '0' ||
            hero.pet_id !== pet_id ||
            (hero.trial_pet && hero.trial_pet !== '0') ||
            petPlans.has(pet_id)
        )
            continue
        const slot = actorSlot(roster, pet_id),
            pet = roster[slot]
        if (pet?.type !== 1 || pet.trial || pet.trail || pet.is_trial || pet.abyss || pet.hero_id !== hero_id) continue
        const favor = petFavor && petFavorPlan(tables, state, pet, petFavor, 160, now)
        const experience = petExp && gainExperience(tables.get('pet_level'), playerLevel, pet.lv, pet.exp ?? 0, petExp)
        if (favor?.gained || experience) petPlans.set(pet_id, { slot, favor, experience })
        if (actorIds.has(hero_id) || favor?.levels || (experience && experience.level !== pet.lv))
            actorIds.add(hero_id).add(pet_id)
    }
    if (changedHeroes.size) {
        applyBattleHeroUpdates(c, (hero) => changedHeroes.get(hero.guid) ?? hero)
        // Game already publishes 5008 for gold and drops from the same report.
        c.battleHeroUpdates = [...changedHeroes.values()]
    }
    if (!petPlans.size) {
        if (actorIds.size) c.battleLevelActors = actorIds
        return
    }
    const close = !hasPetDraft(state) && managePets(state, (pet) => ({ ...pet }))
    const pets = []
    let upgraded = 0
    for (const [id, { slot, favor, experience }] of petPlans) {
        const pet = hasPetDraft(state) ? editPet(state, id, slot) : editStatePath(state, ['pets', slot])
        if (favor?.gained) {
            if (state.petCaressPeriods?.[id] !== favor.day) {
                editStatePath(state, ['petCaressPeriods'])
                applyPetFavorPlan(state, pet, favor)
            } else Object.assign(pet, favor.updates)
        }
        if (experience) {
            if (experience.level > pet.lv) upgraded++
            applyPetExperience(tables, pet, experience)
        }
        pets.push(pet)
    }
    if (close) close()
    if (upgraded && recordActiveProgress(tables, state, 15002, upgraded, now)) c.battleActiveChanged = true
    const beforeRevision = state.petRevision ?? 0
    state.petRevision = beforeRevision + 1
    if (!actorIds.size && state.handbookObservedPetRevision === beforeRevision)
        state.handbookObservedPetRevision = state.petRevision
    c.battlePetSync = { beforeRevision, pets, actorIds }
}
