import { ErrorCode } from './error-codes.js'
import policy from '../configs/home-dorm-topic-policy.json' with { type: 'json' }
import { homeBuildingGroup } from './home-building-availability.js'
import { markHeroFavorLevelChange } from './hero-change-sources.js'
import { randomInt } from 'node:crypto'
import { ensure, hero } from './handlers/common.js'
import { starterProfileMode } from './starter-profile.js'
import { permanentHeroFavorRecords } from './hero-favor-ownership.js'
import { currentHeroAvailable } from './hero-compatibility.js'
import { currentWorldHour } from './world-time.js'

const list = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
export const homeMapId = (tables) => Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)
const dormSceneCache = new WeakMap()
const sceneByHero = new WeakMap()
function dormScenes(tables) {
    const rows = tables.get('home_dorm_scene')
    let index = sceneByHero.get(rows)
    if (!index) {
        index = new Map()
        for (const row of rows) if (row.canEnterDorm === 1) index.set(row.heroId, row)
        sceneByHero.set(rows, index)
    }
    return index
}
function dormDefinition(tables, heroId) {
    return dormScenes(tables).get(heroId)
}
const topicsByScene = new WeakMap()
function topicChoices(row) {
    if (!row?.dailyStory) return
    const old = topicsByScene.get(row)
    if (old?.text === row.dailyStory) return old.choices
    const choices = String(row.dailyStory)
        .split('|')
        .filter(Boolean)
        .map((entry) => entry.split('#').map(Number))
    ensure(
        choices.length &&
            choices.every(
                ([id, reward, ...extra]) =>
                    !extra.length && Number.isInteger(id) && id > 0 && Number.isInteger(reward) && reward >= 0,
            ),
        'Invalid dorm daily topic',
        ErrorCode.GameConfig,
    )
    topicsByScene.set(row, { text: row.dailyStory, choices })
    return choices
}
export function hasDormTopic(tables, actor) {
    return !!dormDefinition(tables, actor.conf_id)?.dailyStory
}
export function isDormScene(tables, mapId) {
    let scenes = dormSceneCache.get(tables)
    if (!scenes) {
        scenes = new Set()
        for (const row of tables.get('home_dorm_scene'))
            for (const field of ['sceneId', 'sceneIdNight', 'exclusivedormScene', 'exclusivedormSceneNight'])
                for (const id of list(row[field])) if (Number.isSafeInteger(id) && id > 0) scenes.add(id)
        dormSceneCache.set(tables, scenes)
    }
    return scenes.has(mapId)
}
// The shared ownership reader includes protagonists even when favor=0.
// Its temporary/abyss exclusions precede current-client availability.
const dormHeroes = (tables, state) =>
    permanentHeroFavorRecords(tables, state)
        .map(({ actor }) => actor)
        .filter((actor) => actor.type === undefined || [0, 1].includes(actor.type))
// The ownership reader borrows its rows; gifts and visits change them.
const editableHero = (state, actor) => state.player.heros_info.heros.find((entry) => entry.guid === actor.guid)
export function ownedDormHero(tables, state, guid) {
    const actor = dormHeroes(tables, state).find((entry) => String(entry.guid) === String(guid))
    ensure(actor, 'Dorm hero is not permanently available in the current client', ErrorCode.HeroNotExist)
    return editableHero(state, actor)
}
export function dormSceneConfig(tables, actor) {
    ensure(
        !actor.trail &&
            !actor.trial &&
            !actor.is_trial &&
            !actor.abyss &&
            (actor.type === undefined || [0, 1].includes(actor.type)) &&
            currentHeroAvailable(tables, actor),
        'Dorm hero is unavailable in the current client',
        ErrorCode.HeroNotExist,
    )
    const row = dormDefinition(tables, actor.conf_id)
    ensure(row?.canEnterDorm === 1, 'Hero has no available dorm scene')
    return row
}
export function dormCapacity(tables, build) {
    const row = tables.find('home_building', build.build_id)
    const group = row && homeBuildingGroup(tables, row.groupId)
    ensure(group?.type === 5, 'Building is not a dormitory')
    // CBT3 PageHomeDormitory.RefreshData reads this field, not the older
    // home_building_dorm.checkInMax (which disagrees with both CBT3 buildings).
    ensure(
        Number.isInteger(row.dormCharacterNum) && row.dormCharacterNum > 0,
        'Invalid dorm capacity',
        ErrorCode.GameConfig,
    )
    return row.dormCharacterNum
}
export function hasPermanentDormResident(tables, state) {
    const heroes = new Map(dormHeroes(tables, state).map((actor) => [String(actor.guid), actor]))
    return (state.home?.builds ?? []).some((build) => {
        if (!build.locate || build.status !== 1) return false
        const row = tables.find('home_building', build.build_id),
            group = row && homeBuildingGroup(tables, row.groupId)
        if (group?.type !== 5) return false
        const residents = build.dorm?.dorm_heros ?? []
        ensure(Array.isArray(residents), 'Saved dorm residents are malformed', ErrorCode.GameConfig)
        const capacity = dormCapacity(tables, build)
        return residents.some((slot) => {
            if (!Number.isSafeInteger(slot?.dorm_index) || slot.dorm_index < 1 || slot.dorm_index > capacity)
                return false
            const actor = heroes.get(String(slot.hero_id))
            return !!actor && !!dormDefinition(tables, actor.conf_id)
        })
    })
}
export function ensureHomeDormitories(tables, state) {
    const home = state.home
    if (!home) return false
    let changed = false
    if (!home.dorm) {
        home.dorm = { hero_pajamas: [], back_ground_scene: { rewards: [] }, hero_back_ground: [] }
        changed = true
    }
    // Preserve legacy/sandbox availability. A normal starter owns only
    // explicitly granted styles; current GetIsHasSceneItem0601cec0 checks
    // the6102 ownership list separately from owning the character.
    if (starterProfileMode(state) !== 'normal') {
        const owned = new Set(dormHeroes(tables, state).map((actor) => actor.conf_id))
        const rewards = home.dorm.back_ground_scene.rewards
        for (const item of tables.get('home_dorm_item')) {
            if (!owned.has(item.heroId)) continue
            const scene = dormDefinition(tables, item.heroId)
            const index = scene ? list(scene.unlockItem).indexOf(item.id) : -1
            if (
                index < 0 ||
                ![list(scene.exclusivedormScene)[index], list(scene.exclusivedormSceneNight)[index]].every(
                    (id) => Number.isInteger(id) && tables.find('world_city', id)?.type === 21,
                )
            )
                continue
            const existing = rewards.find((entry) => entry.itemid === item.id)
            if (existing?.itemnum > 0) continue
            const unlocked = { itemtype: 40, itemid: item.id, itemnum: 1 }
            if (existing) Object.assign(existing, unlocked)
            else rewards.push(unlocked)
            changed = true
        }
    }
    for (const build of [...home.builds, ...(home.storedBuilds ?? [])]) {
        const row = tables.find('home_building', build.build_id)
        const group = row && homeBuildingGroup(tables, row.groupId)
        if (group?.type !== 5) continue
        if (!build.dorm) {
            build.dorm = { block_id: build.locate?.block_id ?? 0, name: '', hero_ids: [], dorm_heros: [] }
            changed = true
        }
        build.dorm.hero_ids ??= []
        build.dorm.dorm_heros ??= build.dorm.hero_ids.map((hero_id, i) => ({ hero_id, dorm_index: i + 1 }))
        const block = build.locate?.block_id ?? 0
        if (build.dorm.block_id !== block) {
            build.dorm.block_id = block
            changed = true
        }
    }
    if (changed) state.homeRevision = (state.homeRevision ?? 0) + 1
    return changed
}
export function dormBuilding(tables, state, guid) {
    ensureHomeDormitories(tables, state)
    const build = state.home?.builds.find((entry) => entry.guid === guid)
    ensure(build?.locate && build.status === 1, 'Dormitory is not placed or ready')
    dormCapacity(tables, build)
    return build
}
export function syncDormResidents(state) {
    const residence = new Map()
    for (const build of state.home.builds) {
        if (!build.dorm) continue
        build.dorm.dorm_heros.sort((a, b) => a.dorm_index - b.dorm_index)
        build.dorm.hero_ids = build.dorm.dorm_heros.map((slot) => slot.hero_id)
        for (const slot of build.dorm.dorm_heros) residence.set(slot.hero_id, build.guid)
    }
    for (const actor of state.player.heros_info.heros) actor.dorm_id = residence.get(actor.guid) ?? 0
}
export function dormBackground(tables, state, actor, itemid = 0) {
    const row = dormSceneConfig(tables, actor)
    let sceneid = row.sceneId,
        night_sceneid = row.sceneIdNight
    if (itemid) {
        const index = list(row.unlockItem).indexOf(itemid)
        ensure(
            index >= 0 && tables.find('home_dorm_item', itemid)?.heroId === actor.conf_id,
            'Dorm style belongs to another hero',
        )
        ensure(
            state.home.dorm.back_ground_scene.rewards.some((entry) => entry.itemid === itemid && entry.itemnum > 0),
            'Dorm style is not owned',
        )
        sceneid = list(row.exclusivedormScene)[index]
        night_sceneid = list(row.exclusivedormSceneNight)[index]
    }
    ensure(
        [sceneid, night_sceneid].every((id) => Number.isInteger(id) && tables.find('world_city', id)?.type === 21),
        'Missing dorm day/night scenes',
        ErrorCode.HomeDormSceneConfNone,
    )
    return { hero_id: actor.guid, sceneid, night_sceneid, itemid }
}
export function dormPayload(tables, state) {
    ensureHomeDormitories(tables, state)
    const data = state.home.dorm,
        actors = dormHeroes(tables, state),
        actorIds = new Set(actors.map((actor) => String(actor.guid)))
    ensure(
        data.hero_pajamas === undefined || Array.isArray(data.hero_pajamas),
        'Saved dorm pajamas are malformed',
        ErrorCode.GameConfig,
    )
    const scenes = dormScenes(tables),
        selected = new Map()
    // Preserve first-match behavior for old duplicate assignments.
    for (const entry of data.hero_back_ground ?? [])
        if (!selected.has(entry.hero_id)) selected.set(entry.hero_id, entry.itemid)
    return {
        ...data,
        // Assignment projection only; preserve raw pajamas and style ownership.
        hero_pajamas: (data.hero_pajamas ?? []).filter((entry) => actorIds.has(String(entry.hero_id))),
        hero_back_ground: actors
            .filter((actor) => scenes.has(actor.conf_id))
            .map((actor) => dormBackground(tables, state, actor, selected.get(actor.guid) ?? 0)),
    }
}
export function grantDormStyle(tables, state, itemid) {
    ensure(tables.find('home_dorm_item', itemid), 'Unknown dorm style', ErrorCode.HomeDormFurnitureConf)
    ensureHomeDormitories(tables, state)
    const rewards = state.home.dorm.back_ground_scene.rewards
    if (rewards.some((entry) => entry.itemid === itemid)) return
    rewards.push({ itemtype: 40, itemid, itemnum: 1 })
    state.homeRevision = (state.homeRevision ?? 0) + 1
}
export function dormPosition(tables, state, background) {
    const hour = currentWorldHour(tables, state)
    const daytime = String(tables.get('game').find((row) => row.title === 'LOADING_DAYTIME')?.value)
        .split(',')
        .map(Number)
    ensure(
        daytime.length === 2 && daytime.every(Number.isFinite) && Number.isFinite(hour),
        'Invalid dorm time configuration',
        ErrorCode.GameConfig,
    )
    const map = hour >= daytime[0] && hour < daytime[1] ? background.sceneid : background.night_sceneid
    const point = tables.get('world_borthpos').find((row) => row.cityId === map && row.mainPoint === 1)
    ensure(point, 'Dorm scene spawn is missing', ErrorCode.NotFoundBirthPoint)
    return tables.position(point)
}
export function activeDormVisit(tables, state) {
    const visit = state.home?.dormVisit
    if (!visit || visit.map_id !== state.world.map_id || tables.find('world_city', state.world.map_id)?.type !== 21)
        return null
    const build = state.home.builds.find((entry) => entry.guid === visit.build_guid)
    if (!build?.dorm?.dorm_heros.some((slot) => slot.hero_id === visit.hero_id)) return null
    return visit
}
function refreshDay(tables, now) {
    const hour = Number(tables.get('game').find((row) => row.title === 'DAILY_REFRESH_TIME')?.value)
    ensure(Number.isFinite(hour), 'Missing daily refresh hour', ErrorCode.GameConfig)
    return Math.floor((now + (8 - hour) * 3600) / 86400)
}
export function dormDayDue(tables, state, now) {
    return !!state.home?.dormTopics && state.home.dormTopics.day !== refreshDay(tables, now)
}
export function refreshDormGiftDay(tables, state, now) {
    const day = refreshDay(tables, now),
        basic = state.player.basic_info
    if (state.home.dormGiftDay === day) return
    const last = basic.hero_gift_info?.last_time
    if (!last || refreshDay(tables, last) !== day) {
        basic.hero_gift_info = { gift_num: 0, last_time: now }
        for (const actor of state.player.heros_info.heros) actor.daily_gift_num = 0
    }
    state.home.dormGiftDay = day
}
export function addHeroFavorability(tables, actor, amount, state) {
    ensure(
        Number.isSafeInteger(amount) && amount >= 0 && amount <= 0xffffffff,
        'Invalid hero favorability reward',
        ErrorCode.GameConfig,
    )
    const levels = new Map(
        tables.get('hero_favorability_exp').map((row) => [row.favorabilityLevel, row.favorabilityExp]),
    )
    const max = Math.max(...levels.keys())
    let level = actor.favorability_lv ?? 0,
        exp = actor.favorability_exp ?? 0
    const reward = level < max ? amount : 0
    exp += reward
    while (level < max) {
        const required = levels.get(level)
        ensure(levels.has(level), 'Missing hero favorability curve', ErrorCode.HeroFavorConfNone)
        ensure(Number.isInteger(required) && required > 0, 'Invalid hero favorability curve', ErrorCode.GameConfig)
        if (exp < required) break
        exp -= required
        level++
        const info = tables
            .get('hero_favorability_info')
            .find((row) => row.heroId === actor.conf_id && row.favorabilityLevel === level)
        if (info?.reward) {
            actor.store_favor_rewards ??= []
            if (!actor.store_favor_rewards.includes(info.id)) actor.store_favor_rewards.push(info.id)
        }
    }
    if (state && level !== (actor.favorability_lv ?? 0))
        markHeroFavorLevelChange(tables, state, actor, actor.favorability_lv ?? 0, level)
    actor.favorability_lv = level
    actor.favorability_exp = level === max ? 0 : exp
    return reward
}
export function dormTopics(tables, state, now, rng = randomInt) {
    ensure(
        policy.assignment === 'one-per-eligible-permanent-hero' && policy.selection === 'uniform-per-reset-day',
        'Unsupported dorm topic policy',
        ErrorCode.GameConfig,
    )
    refreshDormGiftDay(tables, state, now)
    const day = refreshDay(tables, now)
    const topics = (state.home.dormTopics ??= { day, heroes: {} })
    if (topics.day !== day) {
        topics.day = day
        topics.heroes = {}
    }
    const storys = []
    for (const actor of dormHeroes(tables, state)) {
        const choices = topicChoices(dormDefinition(tables, actor.conf_id))
        if (!choices) continue
        topics.heroes[actor.conf_id] ??= { story_id: choices[rng(choices.length)][0], complete: false }
        const selected = topics.heroes[actor.conf_id]
        if (!selected.complete) storys.push({ heor_id: actor.conf_id, story_id: selected.story_id })
    }
    return { storys }
}
export function claimDormTopic(tables, state, request, now) {
    dormTopics(tables, state, now)
    const visit = activeDormVisit(tables, state)
    ensure(visit || state.world.map_id === homeMapId(tables), 'Daily topic requires home or an active dorm visit')
    const actor = dormHeroes(tables, state).find((entry) => entry.conf_id === request?.heor_id)
    ensure(actor, 'Daily topic hero is not permanently available', ErrorCode.HeroNotExist)
    ensure(!visit || visit.hero_id === actor.guid, 'Daily topic belongs to another hero')
    const selected = state.home.dormTopics.heroes[actor.conf_id]
    ensure(selected?.story_id === request.story_id, 'Daily topic was not offered')
    if (selected.complete) return { storys: request, favorability: 0 }
    const row = dormSceneConfig(tables, actor)
    const choice = topicChoices(row)?.find(([id]) => id === request.story_id)
    ensure(choice, 'Daily topic configuration missing', ErrorCode.GameConfig)
    const reward = addHeroFavorability(tables, editableHero(state, actor), choice[1], state)
    selected.complete = true
    return { storys: request, favorability: reward }
}
