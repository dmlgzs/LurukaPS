import { copyData, equalData } from './plain-data.js'
import { markAchievementSource, onlyObserved, readDraftField, trackedRows } from './dirty-rows.js'
import { worldWriteCheck } from './world-object-draft.js'
import { hasPetDraft, petView } from './roster-draft.js'
import { worldAchievementSources } from './achievement-world-sources.js'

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
    'home-state building-placement home-monument state-counter pet-labor production production-category cooking-variety canteen-food farm-harvest forge tool-collection reclaimed-fields home-precise-station world-collection-restore',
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
sources('chatBehaviorProgress', 'chat-behavior')
sources('chatSpecialMemeProgress', 'chat-special-meme')
sources('friendAcquisitionProgress', 'friend-acquisition')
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
    ['jiyiPavillion', 'jiyi-achievement'],
    ['captureProbabilityProgress', 'capture-probability'],
    ['captureTalentProgress', 'capture-talent'],
    ['enemyBreakProgress', 'enemy-break'],
    ['playerDamageProgress', 'player-damage-total'],
    ['playerDamagePeakProgress', 'player-damage-peak'],
    ['heroDefeatProgress', 'hero-defeat'],
    ['wildDefeats', 'wild-defeat'],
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
    ['abbyBreakProgress', 'abby-break'],
    ['bossRageProgress', 'boss-rage'],
    ['pengpengHitProgress', 'pengpeng-hit'],
    ['youyouHeavyHitProgress', 'youyou-heavy-hit'],
    ['starbornCopyProgress', 'starborn-copy'],
    ['mittySpawnProgress', 'mitty-spawn'],
    ['metsaPickupProgress', 'metsa-pickup'],
    ['faridahPursuitProgress', 'faridah-pursuit'],
    ['lilyGuardProgress', 'lily-guard'],
    ['mapleSecondStageProgress', 'maple-second-stage'],
    ['cathbelleReleaseProgress', 'cathbelle-release'],
    ['peipeiReleaseProgress', 'peipei-release'],
    ['morwynConsumeProgress', 'morwyn-consume'],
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

export const ordinaryAchievementSources = new Set([...roots.values()].flatMap((keys) => [...keys]))
export function achievementSourceFields(source) {
    return [...roots].filter(([, sources]) => sources.has(source)).map(([field]) => field)
}
// Legacy entry callers can prepare these domains after observing achievements.
// Prepared entry snapshots instead establish their baseline after all producers.
export const entryAchievementSources = new Set(
    ['home', 'homeExchange', 'activities', 'entrust', 'dormClientProgress', 'weeklyDungeonQuota', 'mailboxV1'].flatMap(
        (field) => [...roots.get(field)],
    ),
)
const checks = new WeakMap()
export const hasAchievementWriteTracking = (state) => checks.has(state)
export function checkAchievementWrites(state) {
    checks.get(state)?.()
}

// Legacy callers can keep a nested reference across observations. Compare only
// the condition inputs that have escaped, advancing the checkpoint after a write.
const inputs = {
    player: {
        level: (p) => readDraftField(p, 'basic_info')?.lv,
        'hero-roster ornaments': (p) => readDraftField(p, 'heros_info')?.heros,
        'starter-formation': (p) => readDraftField(p, 'group_mgrs'),
        'shared-counter': (p) => readDraftField(p, 'soulessence_infos')?.soulessences,
        'card-stock': (p) => readDraftField(p, 'sbag_infos')?.items,
    },
    combat: { 'starter-formation': (b) => !!readDraftField(b, 'npcDuel') },
    world: {
        'all-world-points': (w) => readDraftField(w, 'points'),
        'starter-formation': (w) => w?.map_id,
        'pet-state': (w) => w?.map_id,
    },
    home: {
        'home-state': (h) => h != null,
        'state-counter': (h) => h?.level,
        'building-placement home-monument home-precise-station': (h) => readDraftField(h, 'builds'),
        'home-precise-station': (h) => readDraftField(h, 'ranches'),
        'world-collection-restore': (h) => readDraftField(h, 'worldCollections'),
        'reclaimed-fields': (h) => readDraftField(h, 'reclamationProgress'),
        'farm-harvest': (h) => readDraftField(h, 'farmHarvestProgress'),
        'canteen-food': (h) => readDraftField(h, 'canteenFoodAdditions'),
        forge: (h) => readDraftField(h, 'forgeProgress'),
        'production production-category cooking-variety': (h) => readDraftField(h, 'productionProgress'),
    },
}
const identity = (value) => value
// Pets nobody edited are still the sealed rows of the save. Only the others
// can change again and need a copy.
function checkpoint(value, sealed) {
    if (trackedRows(value) && Object.isFrozen(value)) return value
    if (sealed && Array.isArray(value)) return value.map((row) => (frozenRow(row) ? row : copyData(row)))
    return copyData(value)
}
const frozenRow = (row) => row !== null && typeof row === 'object' && Object.isFrozen(row)
// One observed value can drive several conditions. Compare and checkpoint it
// once, then fan the same change out to every original source.
const selectors = new Map(
    Object.entries(inputs).map(([name, fields]) => [
        name,
        Object.entries(fields).map(([keys, get]) => [keys.split(' '), get]),
    ]),
)
const whole = [[null, identity]]
function watchWorldSources(state, keys, tables) {
    let notified
    const classify =
        tables?.find &&
        ((key, before, after) => {
            if (notified?.size === keys.size) return
            for (const source of worldAchievementSources(tables, key, before, after, keys))
                (notified ??= new Set()).add(source)
        })
    const changed = worldWriteCheck(state, classify || undefined)
    if (!changed) return
    return () => {
        if (changed()) for (const source of classify ? (notified ?? []) : keys) markAchievementSource(state, source)
        notified?.clear()
    }
}
export function watchAchievementWrites(state, base, borrowed, sourceTables) {
    const restore = [],
        check = []
    let terminal = false
    for (const [field, keys] of roots) {
        const descriptor = Object.getOwnPropertyDescriptor(state, field)
        const worldChanged = field === 'worldObjects' && watchWorldSources(state, keys, sourceTables)
        if (worldChanged) {
            check.push(worldChanged)
            continue
        }
        const managed = field === 'pets' && hasPetDraft(state) ? petView : null
        let old,
            exposed = false
        const values = selectors.get(field) ?? whole
        function remember(value, isolated) {
            if (exposed) return
            exposed = true
            old = values.map(([, get]) => {
                const row = get(value)
                return isolated || trackedRows(row) ? row : copyData(row)
            })
        }
        function compare() {
            if (!exposed) return
            // An opened branch reads each input through its own view. A whole
            // projection would first expand every other field, hit history included.
            const value = managed
                ? managed(state)
                : borrowed && selectors.has(field)
                  ? state[field]
                  : readDraftField(state, field)
            for (let i = 0; i < values.length; i++) {
                const [key, get] = values[i],
                    current = get(value)
                if (field === 'achievements' && onlyObserved(old[i], current)) {
                    if (!terminal) old[i] = { ...current }
                    continue
                }
                if (equalData(current, old[i])) continue
                if (key) for (const source of key) markAchievementSource(state, source)
                else for (const source of keys) markAchievementSource(state, source)
                // Published tracked rows are immutable, as at initial capture.
                // Retain that identity; escaped mutable values still detach.
                if (!terminal) old[i] = checkpoint(current, !!managed)
            }
        }
        if (managed) {
            remember(managed(state), true)
            check.push(compare)
            continue
        }
        // The local draft already detects first access, replacement and
        // deletion. Wrapping its getter would turn read-only checks into edits.
        if (borrowed?.(field)) {
            check.push(() => {
                if (borrowed(field)) return
                remember(base[field], true)
                compare()
            })
            continue
        }
        if (!descriptor) {
            check.push(() => {
                if (!exposed && Object.hasOwn(state, field)) remember(undefined, true)
                compare()
            })
            continue
        }
        let current = descriptor
        function install() {
            Object.defineProperty(state, field, { get, set, configurable: true, enumerable: descriptor.enumerable })
        }
        function get() {
            const value = current.get ? current.get.call(state) : current.value
            if (current.get) {
                const next = Object.getOwnPropertyDescriptor(state, field)
                if (next && next.get !== get) {
                    current = next
                    install()
                }
            }
            if (!exposed && value !== null && typeof value === 'object') remember(base ? base[field] : value, !!base)
            return value
        }
        function set(value) {
            if (!exposed) remember(base ? base[field] : get(), !!base)
            if (current.set) {
                current.set.call(state, value)
                current = Object.getOwnPropertyDescriptor(state, field)
                install()
            } else current = { value, writable: true, configurable: true, enumerable: descriptor.enumerable }
        }
        install()
        check.push(() => {
            if (!exposed && Object.getOwnPropertyDescriptor(state, field)?.get !== get) {
                if (!base && descriptor.get) for (const source of keys) markAchievementSource(state, source)
                remember(base ? base[field] : descriptor.value, !!base)
            }
            compare()
        })
        restore.push(() => {
            if (Object.getOwnPropertyDescriptor(state, field)?.get === get) Object.defineProperty(state, field, current)
        })
    }
    checks.set(state, () => {
        for (const run of check) run()
    })
    return () => {
        terminal = true
        try {
            checkAchievementWrites(state)
        } finally {
            for (const finish of restore) finish()
            checks.delete(state)
        }
    }
}
