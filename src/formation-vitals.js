import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { heroView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { currentHeroAvailable } from './hero-compatibility.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { heroBattleLimits, heroModules } from './battle.js'

// FormationManager.GetFormationHeroHp reads current HP when present, and
// only falls back to the attribute maximum for a hero without a vitals row.
export function formationHeroHp(c, h) {
    ensure(h && currentHeroAvailable(c.tables, h), 'Formation hero unavailable', ErrorCode.HeroNotExist)
    const vitals = readDraftField(readDraftBranch(c.state.player, 'heros_info'), 'battle_infos')
    ensure(Array.isArray(vitals), 'Missing formation battle data', ErrorCode.GameConfig)
    const info = vitals.find((row) => row.hero_id === h.guid)
    const hp = info ? info.hp : heroBattleLimits(heroModules(c.tables, c.state, h, true)).hp
    ensure(Number.isSafeInteger(hp) && hp >= 0, 'Invalid formation HP', ErrorCode.GameConfig)
    return hp
}

// A stale control can survive the lethal hit until the switch request arrives.
// Prefer it only while alive. A temporary slot must resolve to its actual actor.
export function livingFormationMember(c, ids, preferred, code, temporary) {
    const heroes = heroView(c.state)
    let member
    for (const id of ids) {
        const hero = findActor(heroes, id) ?? temporary?.find((h) => h.guid === id)
        const hp = formationHeroHp(c, hero)
        if (hp > 0 && (!member || id === preferred)) member = { hero, hp }
    }
    ensure(member, 'Formation has no living hero', code)
    return member
}
