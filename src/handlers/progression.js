import { markAchievementSource } from '../dirty-rows.js'
import { recordLevelUpSuccess } from '../level-up-success.js'
import { ErrorCode } from '../error-codes.js'
import { requirePetFeedable } from '../pet-ability-decay.js'
import { recordActiveProgress } from '../daily-active.js'
import { ensure } from './common.js'
import { editHero, editPet } from '../roster-draft.js'
import { aggregateCosts, spend } from '../inventory.js'
import { currentHeroAvailable } from '../hero-compatibility.js'
import { petGrade } from '../pets.js'
import { requirePlayerOutOfBattle } from '../player-battle-state.js'

// Each external table array has its own lifetime. Share the same index for
// material feeds, battle rewards, trips and duels without caching player data.
const curves = new WeakMap()
function levelCurve(rows) {
    let curve = curves.get(rows)
    if (!curve) {
        curve = {
            sorted: rows.slice().sort((a, b) => a.lv - b.lv),
            byLevel: new Map(rows.map((r) => [r.lv, r])),
            caps: new Map(),
        }
        curves.set(rows, curve)
    }
    return curve
}
function gameValue(tables, key) {
    const row = tables.get('game').find((r) => r.title === key)
    ensure(row, `Missing game setting ${key}`, ErrorCode.GameConfig)
    return row.value
}
export function maximumLevel(rows, playerLevel) {
    const { sorted, caps } = levelCurve(rows)
    const saved = caps.get(playerLevel)
    if (saved !== undefined) return saved
    let max = 1
    for (const row of sorted) {
        if (row.lv <= 1) continue
        ensure(row.lv === max + 1, 'Non-contiguous level table', ErrorCode.GameConfig)
        const condition = String(row.condition || '')
            .split('|')
            .filter(Boolean)
            .map(Number)
        if (condition.length) {
            ensure(
                condition.length === 2 &&
                    condition[0] === 2004 &&
                    Number.isSafeInteger(condition[1]) &&
                    condition[1] >= 0,
                'Unsupported level condition',
                ErrorCode.GameConfig,
            )
            if (playerLevel < condition[1]) break
        }
        max = row.lv
    }
    caps.set(playerLevel, max)
    return max
}
export function advanceLevel(rows, level, experience, gain, cap) {
    ensure(Number.isSafeInteger(gain) && gain > 0, 'Invalid experience')
    ensure(level < cap, 'Already at level cap')
    let exp = experience + gain
    ensure(Number.isSafeInteger(exp) && exp <= 0xffffffff, 'Experience overflow')
    const { byLevel } = levelCurve(rows)
    while (level < cap) {
        const need = byLevel.get(level)?.exp
        ensure(Number.isSafeInteger(need) && need > 0, 'Invalid level curve', ErrorCode.GameConfig)
        if (exp < need) break
        exp -= need
        level++
    }
    return { level, exp }
}
export function applyPetExperience(tables, pet, result) {
    const leveled = result.level !== pet.lv
    pet.lv = result.level
    pet.exp = result.exp
    if (leveled) pet.grade = petGrade(tables, pet)
}
export function registerProgression(on) {
    for (const kind of ['Hero', 'Pet'])
        on(`LvUp${kind}`, (c, r) => {
            const isHero = kind === 'Hero'
            requirePlayerOutOfBattle(c, isHero ? 1010 : 1015)
            const entity = isHero ? editHero(c.state, String(r.hero_id)) : editPet(c.state, String(r.pet_id))
            ensure(entity, 'Upgrade target is not owned', isHero ? ErrorCode.HeroNotExist : ErrorCode.PetNotExist)
            if (isHero)
                ensure(
                    currentHeroAvailable(c.tables, entity),
                    'Hero unavailable in the current roster',
                    ErrorCode.HeroNotExist,
                )
            if (!isHero) requirePetFeedable(c.tables, c.state, entity)
            ensure(
                r.items?.length,
                'Missing experience materials',
                isHero ? ErrorCode.UnitLvUpItem : ErrorCode.PetLvItemSizeInvilid,
            )
            const costs = aggregateCosts(r.items),
                allowed = isHero
                    ? [400000, 400001, 400002, 400003]
                    : String(gameValue(c.tables, 'PET_EXPITEMID')).split('|').map(Number)
            let gain = 0
            for (const [id, count] of costs) {
                ensure(
                    allowed.includes(id),
                    'Not an experience material',
                    isHero ? ErrorCode.UnitLvUpItem : ErrorCode.PetLvItemInvilid,
                )
                const config = c.tables.find('common_item', id)
                const exp = Number(config?.useFunction)
                ensure(Number.isSafeInteger(exp) && exp > 0, 'Invalid material config', ErrorCode.GameConfig)
                gain += exp * count
                ensure(Number.isSafeInteger(gain), 'Experience overflow')
            }
            const rows = c.tables.get(isHero ? 'hero_level' : 'pet_level'),
                cap = maximumLevel(rows, c.state.player.basic_info.lv)
            const result = advanceLevel(
                rows,
                isHero ? entity.hero_lv : entity.lv,
                isHero ? entity.hero_exp : entity.exp,
                gain,
                cap,
            )
            const ratio = Number(gameValue(c.tables, isHero ? 'HERO_LEVELUP_GOLD' : 'PET_LEVELUP_GOLD'))
            ensure(Number.isSafeInteger(ratio) && ratio >= 0, 'Invalid gold ratio', ErrorCode.GameConfig)
            const product = BigInt(gain) * BigInt(ratio)
            const gold = Number(product / 10000n)
            ensure(Number.isSafeInteger(gold), 'Gold cost overflow')
            spend(c.state, costs, gold, c.now, isHero ? ErrorCode.HeroLvItemLack : ErrorCode.PetLvItemLack)
            const previousLevel = isHero ? entity.hero_lv : entity.lv
            if (isHero) {
                markAchievementSource(c.state, 'shared-counter')
                entity.hero_lv = result.level
                entity.hero_exp = result.exp
            } else {
                applyPetExperience(c.tables, entity, result)
                c.state.petRevision = (c.state.petRevision ?? 0) + 1
            }
            if (result.level > previousLevel && !entity.trail && entity.type !== 2)
                recordActiveProgress(c.tables, c.state, isHero ? 15000 : 15002, 1, c.now)
            if (!isHero) {
                // Game settles handbook bonuses and the inventory delta before
                // publishing 6509. A second, earlier snapshot can be stale.
                const leveled = result.level > previousLevel
                c.petGrowth = { guid: entity.guid, leveled, attributesChanged: leveled }
                return { rewards: [] }
            }
            recordLevelUpSuccess(c.state, 'hero', entity, previousLevel, result.level)
            // HeroManager reads the updated hero and materials in the same
            // success callback. Game combines both in the settled 5008.
            c.heroGrowth = { owners: new Set([entity.guid]), attributesChanged: result.level > previousLevel }
            return { rewards: [] }
        })
}
