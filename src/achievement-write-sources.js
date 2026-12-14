import { markAchievementSource } from './dirty-rows.js'
import { hasWorldDraft } from './world-object-draft.js'
import { hasPetDraft } from './roster-draft.js'

// A read of a mutable domain grants write access to every descendant. Register
// that intent before exposing it, including callers which do not use a setter.
// Frozen managed rosters use their existing edit/open/replace barriers instead.
const roots = new Map()
function sources(fields, keys) {
    for (const field of fields.split(' ')) {
        const values = roots.get(field) ?? new Set()
        for (const key of keys.split(' ')) values.add(key)
        roots.set(field, values)
    }
}
sources(
    'player',
    'level hero-roster hero-count hero-rank hero-favor card-stock shared-counter starter-formation pet-state home-currency',
)
sources(
    'pets petEvolutionHistory trialGroup abyssRun cultTrial kiboDuelTrialProfiles',
    'pet-roster pet-state snapshot:12040 pet-gene pet-labor pet-starsoul shared-counter starter-formation pet-combat-species',
)
sources(
    'home',
    'home-state building-placement state-counter pet-labor production production-category cooking-variety canteen-food farm-harvest forge tool-collection reclaimed-fields home-precise-station world-collection-restore',
)
sources('world worldObjects', 'all-world-points state-counter world-collection-restore pet-area')
sources('taskRecords tasks taskEpochs taskEvents taskFinishReceipts', 'completed-task completed-task-node')
sources('readingBooks', 'reading')
sources(
    'noviceCounters petCaptureResults',
    'shared-counter capture-family capture-specific capture-card-event state-counter capture-talent',
)
sources('petHandbook', 'pet-state state-counter snapshot:12040')
sources('exploration', 'pet-area state-counter')
sources('petCaressProgress', 'state-counter')
sources('ornaments ornamentEnhanceProgress', 'ornaments')
sources('homeExchange', 'home-orders max-price-sale')
sources('astraxiom', 'astraxiom-level')
sources('entrust', 'entrust-stars')
sources('weeklyDungeonRecords weeklyDungeonQuota', 'weekly-clears')
sources('materialDungeonRecords materialClearRevision', 'material-clears')
sources('activities', 'cultivation cult-rank')
sources('shopPurchases', 'shop-clear')
sources('firstShopPurchaseProgress', 'first-shop-purchase')
sources('mailboxV1', 'birthday-mail')
sources('petPotentialTrainReceipts', 'potential-training')
sources('wildEggAcquisition', 'wild-eggs')
sources('worldMaterialCollectionProgress', 'world-material-collection')
sources('worldCollectionRestoreProgress', 'world-collection-restore')
sources('homeShopUnitPrice', 'home-shop-unit-price')
sources('petPuzzleProgress', 'pet-puzzles pet-puzzle-elements')
sources('sceneFirstVisits', 'first-scene-visit')
sources('appearanceSaveProgress', 'saved-eyes')
sources('manualFoodProgress', 'manual-food')
sources('loginDayProgress', 'login-days')
sources('dormClientProgress', 'dorm')
sources('uiClientProgress', 'ui-event')
sources('homeEmptyWorkProgress', 'home-empty-work')
sources('mountNoFoodProgress mountNoFoodRuntime', 'mount-no-food')
sources('petStarSoulProgress', 'pet-starsoul')
sources('toolCollectionProgress', 'tool-collection')
sources('combat', 'starter-formation')
for (const [field, key] of [
    ['captureProbabilityProgress', 'capture-probability'],
    ['captureTalentProgress', 'capture-talent'],
    ['enemyBreakProgress', 'enemy-break'],
    ['playerDamageProgress', 'player-damage-total'],
    ['playerDamagePeakProgress', 'player-damage-peak'],
    ['heroDefeatProgress', 'hero-defeat'],
    ['petDefeatProgress', 'pet-defeat'],
    ['worldBossKillProgress', 'world-boss'],
    ['bossBreakKillProgress', 'boss-break-kill'],
    ['bossLowHpProgress', 'boss-low-hp'],
    ['heroSkillKillProgress', 'hero-skill-kill'],
    ['overlimitDamageProgress', 'overlimit-damage'],
    ['parryProgress', 'parry-success'],
    ['comboProgress', 'player-combo'],
    ['petSkillWindowProgress', 'pet-signature-window'],
    ['petHandbookCasts', 'pet-signature-use'],
    ['petCombatSpeciesProgress', 'pet-combat-species'],
    ['noviceDuelVictory', 'duel-victories'],
    ['npcDuelRosterProgress', 'npc-roster'],
    ['npcDuelWeatherProgress', 'npc-weather'],
    ['npcDuelEndProgress', 'npc-end-alive'],
    ['npcFastKillProgress', 'npc-fast-kill'],
    ['npcFirstElementProgress', 'npc-first-element'],
    ['npcSingleKiboKillProgress', 'npc-single-kibo-kill'],
    ['specialMissProgress', 'special-miss'],
    ['crisisClearProgress', 'crisis'],
    ['heroSkillUseProgress', 'hero-skill-use'],
    ['characterSkillUseProgress', 'character-skill'],
    ['characterSummonDamageProgress', 'character-summon-damage'],
    ['lumiDamageProgress', 'lumi-damage'],
    ['xiangziSummonDamageProgress', 'xiangzi-summon-damage'],
    ['characterHealProgress', 'character-heal'],
    ['teraraHealProgress', 'terara-heal'],
    ['xiaoyuBuffProgress', 'xiaoyu-buff'],
    ['nonoBreakProgress', 'nono-break'],
    ['pengpengHitProgress', 'pengpeng-hit'],
    ['mittySpawnProgress', 'mitty-spawn'],
    ['metsaPickupProgress', 'metsa-pickup'],
    ['faridahPursuitProgress', 'faridah-pursuit'],
    ['lilyGuardProgress', 'lily-guard'],
    ['mapleSecondStageProgress', 'maple-second-stage'],
    ['cathbelleReleaseProgress', 'cathbelle-release'],
    ['rubyConsumeProgress', 'ruby-consume'],
])
    sources(field, key)
sources('abyss', 'abyss-level-stars')
sources('crisisDungeons', 'crisis')
sources('worldBossNoDamageProgress', 'world-boss')
sources('homeCurrencyAcquisition', 'home-currency')
sources('worldChestHistory', 'state-counter')
sources('noviceDuelEventWins noviceDuelFeverWins noviceDuelSpeciesWins noviceDuelVictory', 'shared-counter')
sources('npcArenaTrialTrainer trialGroup abyssRun cultTrial', 'hero-count hero-favor ornaments starter-formation')
sources('homeRevision petRevision', 'home-precise-station')
sources('pets player', 'farm-harvest')
sources('player', 'ornaments')
sources('achievements', '*')
sources('world', 'pet-state starter-formation')
sources('captureTalentProgress', 'capture-family capture-specific')
sources('petSignatureUseProgress', 'pet-signature-use')
sources('playableCompletionProgress', 'playable-completion playable-star scene-playables')
sources('mallDebtPack', 'card-stock')
sources('pets', 'home-precise-station')

export function markAchievementRoot(state, field) {
    // Legacy combat forks already have explicit producer notifications.
    if (!checks.has(state)) return
    for (const source of roots.get(field) ?? []) markAchievementSource(state, source)
}

export const ordinaryAchievementSources = new Set([...roots.values()].flatMap((keys) => [...keys]))
const checks = new WeakMap()
const observing = new WeakSet()
export function pauseAchievementSourceReads(state) {
    if (!checks.has(state)) return () => {}
    const nested = observing.has(state)
    observing.add(state)
    return () => {
        if (!nested) observing.delete(state)
    }
}
export function readingAchievementSources(state, read) {
    if (!checks.has(state)) return read()
    const nested = observing.has(state)
    observing.add(state)
    try {
        return read()
    } finally {
        if (!nested) observing.delete(state)
    }
}
export function checkAchievementWrites(state) {
    checks.get(state)?.()
}
export const hasAchievementWriteTracking = (state) => checks.has(state)

export function watchAchievementWrites(state) {
    const restore = []
    const check = []
    for (const field of roots.keys()) {
        // These two keep their exact getter identities for sparse edits.
        if ((field === 'pets' && hasPetDraft(state)) || (field === 'worldObjects' && hasWorldDraft(state))) continue
        const previous = Object.getOwnPropertyDescriptor(state, field)
        if (!previous) {
            check.push(() => {
                if (Object.hasOwn(state, field)) markAchievementRoot(state, field)
            })
            continue
        }
        let touched = false,
            exposed = false,
            current = previous
        function touch(writing = false) {
            if (observing.has(state) && (!writing || field === 'achievements')) return
            exposed = true
            if (!touched) {
                touched = true
                markAchievementRoot(state, field)
            }
        }
        const get = () => {
            const value = current.get ? current.get.call(state) : current.value
            const next = Object.getOwnPropertyDescriptor(state, field)
            if (next?.get !== get && next) {
                current = next
                install()
            }
            if (value !== null && typeof value === 'object') touch()
            return value
        }
        const set = (value) => {
            touch(true)
            if (current.set) {
                current.set.call(state, value)
                current = Object.getOwnPropertyDescriptor(state, field)
            } else
                current = {
                    value,
                    writable: true,
                    configurable: true,
                    enumerable: previous.enumerable,
                }
            install()
        }
        function install() {
            Object.defineProperty(state, field, { get, set, configurable: true, enumerable: previous.enumerable })
        }
        install()
        check.push(() => {
            // A caller can retain a mutable alias across two notifications.
            // Keep its source dirty for this transaction, even without a second get.
            if (exposed) markAchievementRoot(state, field)
            if (Object.getOwnPropertyDescriptor(state, field)?.get !== get) touch()
        })
        restore.push(() => {
            const descriptor = Object.getOwnPropertyDescriptor(state, field)
            if (descriptor?.get === get) Object.defineProperty(state, field, current)
            else touch()
        })
    }
    checks.set(state, () => {
        for (const run of check) run()
    })
    return () => {
        checkAchievementWrites(state)
        for (const finish of restore) finish()
        checks.delete(state)
        observing.delete(state)
    }
}
