import { monumentLevels } from './home-monument-levels.js'
import { seedPlayer } from './player.js'
import { capturedHomeClock } from './home-time.js'
import { restoreRecentProduction } from './recent-production.js'
import { capturedBuildingLevels, savedShortcut } from './home-building-bag.js'
import { capturedAttendance } from './activity-version-sign.js'
import { capturedActivityClaims } from './activity-app-share.js'
import { capturedDoubleDrop } from './activity-double-drop.js'
import { restoreVersionPoints } from './activity-version-points.js'
import { capturedTasks } from './capture-tasks.js'
import { capturedPlayables } from './capture-playables.js'
import { capturedBag, restoreCapturedEquipment } from './capture-inventory.js'
import { capturedExchangeBoard } from './home-exchange-orders.js'
import { capturedExchangeMarket } from './home-exchange.js'
import { capturedHeroes, capturedGroups } from './capture-roster.js'
import { capturedShortcuts } from './shortcuts.js'
import { capturedWorldMarks } from './world-marks.js'
import { capturedWheels } from './handlers/roulette.js'
import { runeBonuses } from './hero-equipment.js'
import { syncCurrencyMirrors, syncLinkPower } from './currency.js'
import {
    restoreCapturedPets,
    restoreCapturedPetVitals,
    restoreCapturedBoxes,
    capturedEggs,
    restoreCapturedRelease,
} from './capture-pets.js'
import { ensureHome, ensureHomeFarmHouses } from './home.js'
import { restoreFarmStorage } from './farm-storage.js'
import { restoreCapturedCrops } from './capture-crops.js'
import { restoreHomeHubOrder } from './home-hub.js'
import { homeBuildingGroup } from './home-building-availability.js'
import { readCanteenFoodLedger } from './canteen-food-ledger.js'
import { buildingGroupLimit } from './home-grid.js'
import { validateCollectionStock } from './collection-claims.js'
import { GameError } from './handlers/common.js'
import { technologyPayload } from './technology.js'
import { dormPayload } from './home-dorm.js'
import { achievementCatalogue, achievementSnapshot, completedAchievementCounts } from './achievements.js'
import { restoreCapturedProgress } from './achievement-capture-progress.js'
import { restoreCapturedRegionalPuzzles } from './regional-puzzle-exploration.js'
import { restoreCapturedWorldPoints } from './world-point-exploration.js'
import { importStarterPetChoice } from './starter-pet-choice.js'
import { importGrowupBook, importPermanentProgress } from './growup-permanent.js'
import { importCultInstances, importCultTrialHistory } from './cult-trial-history.js'
import { importStoryInstances } from './story-instance-history.js'
import { journeySnapshot, observeJourney } from './journey.js'
import { capturedJourney } from './journey-capture.js'
import { battlePassSnapshot } from './battle-pass.js'
import { capturedBattlePass } from './battle-pass-capture.js'
import { activeCatalogue, initialActiveSnapshot, observeActiveSession } from './daily-active.js'
import { abyssDataSnapshot, abyssWireData } from './abyss-data.js'
import { abyssHeroGuid, rotationTeam } from './abyss-roster.js'
import { bossFirstChestCatalogue, bossFirstChestInfo } from './boss-first-chests.js'
import { repeatSnapshot } from './repeat-event.js'
import { capturedRepeatEvent, restoreCapturedRepeatTasks } from './capture-repeat-event.js'
import { worldDifficultySnapshot } from './world-difficulty.js'
import { firstShareSnapshot } from './activity-first-share.js'
import { handbookPlan, preparePetHandbook } from './pet-handbook.js'
import { astraxiomSnapshot } from './astraxiom.js'
import { chatEmojiSnapshot } from './chat-emoji.js'
import { chatBubbleSnapshot, chatBackgroundSnapshot } from './chat-cosmetics.js'
import { isCrisisChallenge } from './crisis-kind.js'
import { crisisDungeonSnapshot } from './crisis-dungeons.js'
import { captureCrisisOpenings } from './crisis-surprise.js'
import { materialClearCatalogue, materialClearFacts } from './material-clear-progress.js'
import { weeklyDungeonSnapshot } from './weekly-dungeons.js'
import { capturedHistoryFields, validInstanceUint64 } from './solo-dungeon-history.js'
import { chestsFor } from './stamina-chest-rules.js'
import { escBackgroundUnlockSnapshot } from './esc-background.js'
import { snackBagsSnapshot } from './snack-bags.js'
import { pamiMailSnapshot } from './pami-mail.js'
import { vehicleSnapshot } from './vehicles.js'
import { mountPayload } from './mounts.js'
import { taskSnapshot } from './tasks.js'
import { duelProgressSnapshot, duelRecordSnapshot } from './kibo-duel-progress.js'
import { duelAreaClaims } from './kibo-duel-area-levels.js'
import { worldLevelLogin } from './world-level.js'
import { CaptureError } from './capture-file.js'
import { mailEffectValid } from './mail-lifetime.js'
import {
    mergeCapturedBasic,
    capturedGuideHistory,
    restoreCapturedCard,
    restoreCapturedTitles,
} from './capture-profile.js'

const byKey = (rows, key) => Object.fromEntries(rows.map((row) => [row[key], row]))

// DungeonEntrustStore.rsp_SCDungeonMaterialInfoSync replaces a row by ID.
// Keep the last row, including zero counts. Validate the three-bit mask
// here so one invalid capture cannot poison 9512 at every subsequent login.
function capturedMaterialRecords(tables, rows, history, skipped) {
    const catalogue = materialClearCatalogue(tables).rows
    const records = {}
    for (const row of Object.values(byKey(rows, 'material_id'))) {
        const { material_id, material_star = 0, success_count = 0, success_time = '0' } = row
        const config = catalogue.get(material_id)
        if (
            !config ||
            !Number.isInteger(material_star) ||
            material_star < 0 ||
            material_star > 7 ||
            !Number.isInteger(success_count) ||
            success_count < 0 ||
            success_count > 0xffffffff ||
            !validInstanceUint64(success_time)
        ) {
            skipped.push(`材料副本 ${material_id}（关卡、星位、次数或时间无效）`)
            continue
        }
        records[material_id] = {
            material_id,
            material_star,
            difficulty_id: config.diff,
            success_count,
            success_time,
            ...(success_count > 0 && history(config.dungeonId, material_id)),
        }
    }
    return records
}

// 9517 is merged by reward ID. CheckEntrustRewardReceived requires a
// positive timestamp. Teaching completion alone never implies payment.
function capturedStarRewards(rows) {
    const claims = {}
    for (const { reward_id, reward_time = 0 } of rows) {
        if (
            !Number.isSafeInteger(reward_id) ||
            reward_id <= 0 ||
            reward_id > 0xffffffff ||
            !Number.isSafeInteger(reward_time) ||
            reward_time < 0 ||
            reward_time > 0xffffffff
        )
            throw new CaptureError('抓包中 9517 的奖励编号或领取时间无效')
        if (reward_time > 0) claims[reward_id] = { reward_id, reward_time }
        else delete claims[reward_id]
    }
    return claims
}
const heroGuid = (config, owner) => String((1n << 56n) | (BigInt(config) << 32n) | BigInt(owner))
const present = (value) => value !== undefined && value !== '0' && value !== 0

// Not part of a login. The page lists these before the import.
export const NOT_IMPORTED = [
    '好友、聊天和组队',
    '家园里正在进行的生产、种植、孵化，以及驻守和进食中的奇波（建筑和科技会导入，奇波回到盒子）',
    '大世界宝箱和采集物（仅恢复自有场景中能与登录探索记录核对的已完成解谜、乌咪和星律）',
    '商店限购次数、商城购买记录、贸易已交订单、出货箱、财报和抽卡历史（可核对的待交订单、行情和抽卡保底会导入）',
    '养成玩法的进行中存档、未核实的局外等级、局内资金及无尽排名（已验证的益友、等级和编号存档可导入），无法核对原周期和条件的活动进度',
    '奇波对决的预设队伍',
    '限时称号和登录时无法确认的未佩戴称号',
    '未完成成就中无法核对的条件明细（可确认的累计数会延续，缺少物种明细的保留数量下限）',
]

function owned(value, map) {
    if (typeof value === 'string') return map.get(value) ?? value
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map((row) => owned(row, map))
    return Object.fromEntries(Object.entries(value).map(([key, row]) => [key, owned(row, map)]))
}

// HeroData.Populate receives final levels. Training and costs use the base
// levels, and both 5001 and 10006 add the equipped runes on publication.
function restoreBaseSkillLevels(tables, hero) {
    const levels = hero.system_skill_levels
    if (!levels?.length) return
    const bonuses = runeBonuses(tables, hero).skills
    if (!bonuses.size) return
    hero.system_skill_levels = levels.map((level, slot) => {
        const base = level - (bonuses.get(slot) ?? 0)
        if (!Number.isSafeInteger(level) || base < 1)
            throw new CaptureError(`角色 ${hero.conf_id} 的第 ${slot + 1} 个技能等级与当前符文加成不符`)
        return base
    })
}

// Builds the save a captured login describes. It still belongs to the UID of
// the capture; copyPlayerState then hands it to the new account. Parts that do
// not fit the current tables are left out and named in `skipped`.
export function captureState({ tables, game, capture, openId, now }) {
    const list = (name) => capture.login.filter((row) => row.name === name).map((row) => row.data)
    const entry = list('CSProtoEnterGame').at(-1),
        uid = entry.data.basic_info.id,
        // Mirrors and deadlines are read as of the login, not of the import.
        at = entry.time || now,
        skipped = []
    if (!Number.isSafeInteger(uid) || uid <= 0 || uid > 0xffffffff) throw new CaptureError('抓包里的玩家 UID 无效')
    // Heroes carry a running number there and their configuration here.
    const updates = list('CSProtoSyncPlayerData')
    const roster = capturedHeroes(entry.data.heros_info, updates)
    const ids = new Map(roster.heros.map((hero) => [String(hero.guid), heroGuid(hero.conf_id, uid)]))
    const messages = (name) => list(name).map((data) => owned(data, ids)),
        first = (name) => messages(name)[0],
        rows = (name, field) => messages(name).flatMap((data) => data[field] ?? [])
    const player = owned(
            { ...entry.data, heros_info: roster, group_mgrs: capturedGroups(entry.data.group_mgrs, updates) },
            ids,
        ),
        state = seedPlayer(tables, uid, openId)
    const known = (kind, table, items, key) => {
        const kept = items.filter((row) => tables.find(table, row[key]))
        if (kept.length < items.length) skipped.push(`${items.length - kept.length} 个${kind}（当前数据表里没有）`)
        return kept
    }

    // The currencies of the entry follow in later updates of the same login.
    const attrs = byKey(player.attr_infos.attrs ?? [], 'attr_id')
    for (const data of updates) {
        if (data.basic_info) mergeCapturedBasic(player.basic_info, owned(data.basic_info, ids))
        for (const row of data.attr_infos?.attrs ?? []) attrs[row.attr_id] = { ...row }
    }
    // An explicit zero balance overrides even a nonzero legacy wallet mirror.
    const amount = (id, fallback) => (attrs[id] ? Number(attrs[id].attr_val ?? 0) : (fallback ?? 0))
    state.player.attr_infos = { ...player.attr_infos, attrs: Object.values(attrs) }
    // A recorded balance belongs to the week of the original 5001. Settle
    // elapsed periods at the first login, not while previewing an import.
    if (Number.isSafeInteger(entry.time) && entry.time > 0 && entry.time <= now)
        state.capturedDungeonQuotaAt = entry.time
    const basic = state.player.basic_info
    for (const [key, value] of Object.entries(player.basic_info))
        if (!accountFields.has(key) && (key !== 'sign' || value)) basic[key] = value
    basic.diamond = amount(1, player.basic_info.diamond)
    basic.gold = amount(2, player.basic_info.gold)
    syncCurrencyMirrors(state.player)

    const heroes = known('角色', 'hero', player.heros_info.heros, 'conf_id')
    for (const hero of heroes) restoreBaseSkillLevels(tables, hero)
    const heroIds = new Set(heroes.map((hero) => hero.guid))
    const petFrames = capture.petFrames?.map((data) => owned(data, ids)) ?? messages('CSProtoPetInfoSync')
    const petSyncs = petFrames.filter((data) => !data.positions)
    const petVitals = restoreCapturedPets(tables, state, petFrames, uid, known)
    const petIds = new Map(state.pets.map((pet) => [pet.guid, pet]))
    // The hero names its partner; the other side must agree.
    for (const pet of state.pets) pet.hero_id = '0'
    for (const hero of heroes) {
        const pet = petIds.get(hero.pet_id)
        if (pet && pet.hero_id === '0') pet.hero_id = hero.guid
        else hero.pet_id = '0'
    }
    importStarterPetChoice(tables, state, petSyncs)
    restoreCapturedBoxes(tables, state, petSyncs, rows('CSProtoPetBoxInfoSync', 'box_infos'), skipped)

    const items = known('道具', 'common_item', capturedBag(capture.login), 'itemid')
    // Bag slots have their own running number in every save.
    items.forEach((row, index) => (row.guid = String(index + 1)))
    state.player.sbag_infos = { items }
    state.inventoryVersion = 1
    state.nextItemGuid = String(items.length + 1)

    const soulIds = restoreCapturedEquipment(tables, state, capture.login, heroes, skipped)

    state.player.heros_info = {
        heros: heroes,
        battle_infos: (player.heros_info.battle_infos ?? []).filter((row) => heroIds.has(row.hero_id)),
    }
    state.player.group_mgrs = formations(player.group_mgrs ?? [], state.player.group_mgrs, heroIds, petIds)
    state.player.guide_infos = capturedGuideHistory(player.guide_infos, updates)
    for (const key of ['settings', 'home_settings', 'custom_options', 'catch_world_boss_info'])
        if (player[key]) state.player[key] = player[key]
    // This account chose its name and appearance long ago.
    state.characterCustomized = true
    delete state.normalStarterAvatar

    const { taskRecords, ...taskData } = capturedTasks(tables, messages('CSProtoTaskSync'))
    state.taskRecords = taskRecords
    state.storyIds = [...new Set(messages('CSProtoStorySync').flatMap((data) => data.infos?.infos ?? []))]
    state.exploration = merged(messages('CSProtoWorldExplorationSync'), {
        mission_info: 'exploration_id',
        map_info: 'map_id',
    })
    state.world.points = [...new Set(messages('CSProtoWorldMapPointSync').flatMap((data) => data.u32s ?? []))]
    place(tables, state, capture, uid)
    restoreCapturedRegionalPuzzles(tables, state, capture, uid, entry.time)
    restoreCapturedWorldPoints(tables, state)

    // Assigns top-level parts and keeps them only if the server can read them.
    const part = (label, build, check) => {
        const fields = build()
        if (!fields) return
        const before = Object.fromEntries(Object.keys(fields).map((key) => [key, state[key]]))
        Object.assign(state, fields)
        try {
            check?.(structuredClone(state))
        } catch (error) {
            console.warn(`[capture-import] ${label}: ${error.message}`)
            skipped.push(`${label}（和当前数据表不符）`)
            for (const [key, value] of Object.entries(before))
                if (value === undefined) delete state[key]
                else state[key] = value
        }
    }
    part(
        '进行中的任务',
        () => taskData,
        (draft) => taskSnapshot(tables, draft),
    )
    buildHome(tables, state, capture, ids, part, skipped, at)
    // 6228 may carry only history. Keep the last actual board at login
    // and ignore subsequent purchases, refreshes and settlement notices.
    const board = list('CSProtoSCHomeExchangeInfo').findLast((r) => r.order_board?.base)?.order_board.base
    const market = list('CSProtoHomeExchangeNewInfo').at(-1)
    if (board || market) {
        const exchange = { history: [], box: [], pendingNotice: { rewards: [] } }
        for (const [label, data, restore] of [
            ['交易站待交订单', board, capturedExchangeBoard],
            ['交易站行情', market, capturedExchangeMarket],
        ]) {
            if (!data) continue
            try {
                const restored = entry.time && restore(tables, state, at, data)
                if (restored) {
                    Object.assign(exchange, restored)
                    continue
                }
            } catch (error) {
                if (!(error instanceof GameError)) throw error
                console.warn(`[capture-import] ${label}: ${error.message}`)
            }
            skipped.push(label + '（无法核对登录时间、当前配置或记录）')
        }
        if (exchange.board || exchange.market) state.homeExchange = exchange
    }
    // The starter's ledger says nothing about the balance that came along.
    delete state.linkPowerLedger
    syncLinkPower(tables, state)

    part('奇波图鉴', () => handbook(tables, state, rows('CSProtoPetHandbookInfoSync', 'infos')))
    const eggSyncs = messages('CSProtoPetEggInfoSync')
    part('奇波蛋', () => capturedEggs(tables, eggSyncs, known, skipped))
    restoreCapturedRelease(state, 'pet', petSyncs, now, game.releaseResetHour)
    restoreCapturedRelease(state, 'egg', eggSyncs, now, game.releaseResetHour)
    const achievementRecords = rows('CSProtoAchievementSync', 'achievements')
    part(
        '成就',
        () => {
            const model = achievementCatalogue(tables),
                entries = {}
            for (const row of achievementRecords) {
                const param = model.byId.get(row.id)?.param,
                    finishTime = Number(row.finish_time ?? 0),
                    value = finishTime ? param : Math.min(row.count?.[0] ?? 0, param)
                if (param === undefined || !value) continue
                const entry = { value, finishTime, claimed: finishTime > 0 && !!row.is_reward }
                const rule = model.rules.get(row.id)
                if (
                    finishTime > 0 &&
                    row.achievement_id === row.id &&
                    completedAchievementCounts(rule, row.count) &&
                    (!rule.supported || row.count.length > 1 || row.count[0] !== value)
                )
                    entry.leafCounts = row.count.slice()
                entries[row.id] = entry
            }
            return {
                achievements: {
                    lastAwardPoint: first('CSProtoAchievementSync').last_achievement_award_point ?? 0,
                    entries,
                },
            }
        },
        (draft) => achievementSnapshot(tables, draft, at),
    )
    part(
        '旅程',
        () => ({
            journey: capturedJourney(tables, list('SCProtoJourneySync'), soulIds, skipped, state.taskRecords, at),
        }),
        (draft) => [observeJourney(tables, draft, undefined, at), journeySnapshot(tables, draft, at)],
    )
    part(
        '抽卡保底',
        () => {
            const catalog = game.gacha.engine().catalog,
                gacha = { pools: {}, history: [], nextRecordId: '1' },
                latest = new Map()
            // 9700 replaces each pool by ID. Validate its last snapshot before
            // allowing it to supply shared pity to any of the other pools.
            for (const data of rows('CSProtoGachaData', 'gacha_pools')) latest.set(data.gacha_pool?.pool_id, data)
            for (const [id, { gacha_pool: pool, pity }] of latest) {
                const row = catalog.pools.get(id)
                if (!row) {
                    skipped.push(
                        Number.isSafeInteger(id) && id > 0
                            ? `卡池 ${id}（当前表未收录，抽数、保底及领奖记录未导入）`
                            : '卡池（缺少有效编号）',
                    )
                    continue
                }
                gacha.pools[id] = {
                    gacha_pool: {
                        ...pool,
                        // Proto2 recorders may omit counters that are still zero.
                        pool_draw_count: pool.pool_draw_count ?? 0,
                        draw_up_hero_count: pool.draw_up_hero_count ?? 0,
                        received_up_count: pool.received_up_count ?? 0,
                        last_gacha_time: String(pool.last_gacha_time ?? 0),
                        // The wire counts draws, the save counts stages.
                        received_stage_count: tables
                            .get('gacha_step')
                            .filter(
                                (step) =>
                                    step.stepId === row.stepId && step.stepCount <= (pool.received_stage_count ?? 0),
                            ).length,
                        received_self_choose: !!pool.received_self_choose,
                        triggered_special_rules: pool.triggered_special_rules ?? [],
                        aimed_item_ids: pool.aimed_item_ids ?? [],
                    },
                    pity: (pity ?? []).map((item) => ({
                        pity_id: item.pity_id,
                        pity_count: item.pity_count ?? 0,
                        is_completed: !!item.is_completed,
                    })),
                }
                try {
                    catalog.snapshot({ gacha }, id)
                } catch (error) {
                    if (!(error instanceof GameError)) throw error
                    delete gacha.pools[id]
                    skipped.push(`卡池 ${id}（抽数、保底或领奖记录与当前配置不符）`)
                }
            }
            return { gacha }
        },
        (draft) => game.gacha.snapshot(draft),
    )
    part(
        '活动领取记录',
        () => ({
            activities: activities(
                game,
                messages('CSProtoActivitySync'),
                messages('SCProtoNDayInfoSync'),
                list('CSProtoSyncArchiveGrowupData'),
                list('CSProtoSyncGrowupExcultivationAssistCharData'),
                rows('CSProtoSyncGrowupExcultivationData', 'data'),
                at,
                uid,
                skipped,
            ),
        }),
        (draft) => game.activities.snapshot(draft, at, { id: uid }),
    )
    part(
        '战令',
        () => capturedBattlePass(tables, capture.login, at),
        (draft) => battlePassSnapshot(tables, draft, at),
    )
    part(
        '每日和每周活跃度',
        () => dailyActive(tables, capture.login, at),
        (draft) => initialActiveSnapshot(tables, draft, at),
    )
    part('月卡', () => {
        const card = first('SCProtoMonthlyCardInfoSync')?.monthly_card_info,
            end = Number(card?.monthly_card_endtime ?? 0),
            rowsById = tables.get('monthly_card')
        if (!end || !rowsById.length) return
        const config = rowsById[0]
        return {
            monthlyCard: {
                config_id: config.id,
                purchase_sdk_id: config.purchaseSdkID,
                end_time: end,
                claim_until: Number(card.monthly_card_client_reward_endtime ?? 0),
            },
        }
    })
    part('声望', () => ({
        reputations: byKey(
            rows('CSProtoReputationInfo', 'infos').map(({ rep_id, value = 0, level = 1 }) => ({
                rep_id,
                value,
                level,
                total: tables
                    .get('reputation_level')
                    .filter((row) => row.reputationId === rep_id && row.reputationlevel < level)
                    .reduce((sum, row) => sum + row.reputationNeed, value),
            })),
            'rep_id',
        ),
    }))
    part(
        '深渊',
        () => ({ abyss: capturedAbyss(list('SCProtoAbyssData').at(-1), state, ids) }),
        (draft) => abyssWireData(abyssDataSnapshot(tables, draft, at)),
    )
    const instances = byKey(rows('CSProtoInstanceInfoSync', 'infos'), 'ins_id'),
        campaignRows = rows('CSProtoMultiCampaignInfoSync', 'camp'),
        wins = byKey(
            campaignRows.filter((row) => row.status === 4),
            'dungeon_id',
        ),
        camps = Object.values(wins)
    importCultInstances(game.activities, state.activities, instances)
    const surprise = captureCrisisOpenings(
        tables,
        Object.values(byKey(campaignRows, 'dungeon_id')),
        at,
        now,
        capture.gridQuery,
    )
    if (surprise) state.crisisSurprise = surprise
    // Stage numbers are reused across families. For materials, 11600 proves
    // the clear and 9512 adds only display fields. For weekly and crisis
    // dungeons, the 9512 row itself must prove the entire matching route.
    const matchingScene = (row) => {
        const boxes = chestsFor(tables, 4, row.dungeon_id)
        return boxes.length === 1 && boxes[0].worldmapcityid === row.dungeon_scene_id
    }
    const materialHistory = (dungeonId, stageId) => {
        const row = wins[dungeonId]
        return row && row.stage_id === stageId && matchingScene(row) ? capturedHistoryFields(row) : {}
    }
    const directWins = (table, label) =>
        camps.filter((row) => {
            const config = tables.find(table, row.stage_id)
            if (!config || config.id !== row.stage_id || config.dungeonId !== row.dungeon_id) return false
            if (table === 'dungeon_crisiscrusade' && !isCrisisChallenge(config)) return false
            const star = row.star ?? 0,
                end = row.end_time ?? '0'
            if (
                matchingScene(row) &&
                Number.isInteger(star) &&
                star >= 0 &&
                star <= 7 &&
                validInstanceUint64(row.clearance_time ?? '0') &&
                validInstanceUint64(end) &&
                Number(end) < 0x100000000 * 1000
            )
                return true
            skipped.push(`${label} ${row.dungeon_id}（场景、星位或通关时间与当前配置不符）`)
            return false
        })
    part('委托副本', () => ({
        entrust: {
            nextInstanceId: 1,
            starRewards: capturedStarRewards(rows('CSProtoEntrustStarRewardSync', 'data')),
            records: byKey(
                rows('CSProtoEntrustInfoSync', 'data').flatMap((row) => {
                    const entry = tables.find('dungeon_entrust', row.entrust_id)
                    if (!entry) return []
                    const instance = instances[entry.dungeonId]
                    return [
                        {
                            ...row,
                            first_reward_claimed: !!instance?.first_reward,
                            ...(instance?.success_time !== undefined ? { capturedSeconds: instance.success_time } : {}),
                        },
                    ]
                }),
                'entrust_id',
            ),
        },
    }))
    part(
        '材料副本',
        () => ({
            materialDungeonRecords: capturedMaterialRecords(
                tables,
                rows('SCProtoDungeonMaterialInfoSync', 'infos'),
                materialHistory,
                skipped,
            ),
        }),
        (draft) => materialClearFacts(tables, draft),
    )
    part(
        '周本',
        () => ({
            weeklyDungeonRecords: byKey(
                directWins('dungeon_weekly', '周本').map((row) => ({
                    weekly_id: row.stage_id,
                    ...capturedHistoryFields(row),
                    map_id: row.dungeon_scene_id,
                    dungeon_id: row.dungeon_id,
                    star: row.star ?? 0,
                    success_count: 1,
                    success_time: String(Math.floor(Number(row.end_time ?? 0) / 1000)),
                    clearance_time: String(row.clearance_time ?? 0),
                })),
                'weekly_id',
            ),
        }),
        (draft) => weeklyDungeonSnapshot(tables, draft),
    )
    part(
        '危机讨伐',
        () => {
            const records = directWins('dungeon_crisiscrusade', '危机讨伐').map((row) => ({
                entry_id: row.stage_id,
                ...capturedHistoryFields(row),
                dungeon_id: row.dungeon_id,
                clear_count: 1,
                achieved_mask: row.star ?? 0,
                last_star_mask: row.star ?? 0,
                score: 0,
                clearance_time: String(row.clearance_time ?? 0),
                success_time: Math.floor(Number(row.end_time ?? 0) / 1000),
            }))
            if (records.length)
                return {
                    crisisDungeons: {
                        version: 1,
                        revision: 1,
                        records: byKey(records, 'entry_id'),
                        victories: {},
                        claims: {},
                    },
                }
        },
        (draft) => crisisDungeonSnapshot(tables, draft),
    )
    part(
        '奇波对决记录',
        () => {
            const syncs = messages('CSProtoKiboDuelGroupInfoSync')
            if (!syncs.length) return
            // Formation pushes replace individual records and areas by ID.
            // Only the newest row for an area carries its claim list.
            const { records, area_infos } = merged(syncs, { records: 'id', area_infos: 'id' })
            return {
                kiboDuelRecords: byKey(records, 'id'),
                kiboDuelAreas: byKey(
                    area_infos.map((row) => ({ ...row, exp: row.exp ?? 0, got_lvl_reward: duelAreaClaims(row) })),
                    'id',
                ),
            }
        },
        (draft) => [duelRecordSnapshot(draft), duelProgressSnapshot(tables, draft)],
    )
    part('世界等级', () => {
        worldLevelLogin(tables, state)
        const { cur_level = 0, free_set = 0, set_time = 0 } = first('CSProtoWorldMapLevelSync') ?? {}
        if (cur_level && state.globalWorldLevel && tables.find('world_difficulty', cur_level))
            return { globalWorldLevel: { ...state.globalWorldLevel, cur_level, free_set, set_time } }
    })
    part(
        '星脉供奉',
        () => ({
            astraxiom: {
                version: 1,
                regions: byKey(
                    rows('SCProtoOculusSync', 'areas').map(({ area_id, submitted_count = 0, claimed_stage = 0 }) => ({
                        area_id,
                        submitted_count,
                        claimed_stage,
                    })),
                    'area_id',
                ),
            },
        }),
        (draft) => astraxiomSnapshot(tables, draft),
    )
    part('玩法完成记录', () => capturedPlayables(tables, capture.login, uid, at))
    part(
        '帕米通信',
        () => ({ pamiMail: letters(tables, messages('CSProtoPamiMailSync'), uid) }),
        (draft) => pamiMailSnapshot(tables, draft, at),
    )
    // Validate the vehicle roster first. Both wheels can supply any of
    // the three selection GUIDs in 6565, independent of login packet order.
    part(
        '载具',
        () => {
            const vehicles = rows('SCProtoVehicleDataSync', 'owned_vehicles')
            if (vehicles.length) return { vehicles }
        },
        (draft) => vehicleSnapshot(tables, draft),
    )
    part(
        '坐骑',
        () => {
            const data = first('CSProtoRideMountInfo'),
                ride = (id) => (petIds.has(id) || state.vehicles?.some((v) => v.guid === id) ? id : '0')
            return (
                data && {
                    mountSaddles: data.mount_saddlerys ?? [],
                    mountRideId: ride(data.ride_id),
                    mountLastRideId: ride(data.last_ride_id),
                    mountLastFlyRideId: ride(data.last_fly_ride_id),
                }
            )
        },
        (draft) => mountPayload(tables, draft),
    )
    // The visit page replaces the owner's history, never the live roster.
    // A recorded visitor PID is historical, not a local player reference.
    const ownHistory = ({ name, data }) =>
        (name === 'CSProtoQueryHomeVisitRecord' || name === 'SCProtoHomeVisitRecordList') && data.creator_id === uid
    const visits = capture.later.findLast(ownHistory) ?? capture.login.findLast(ownHistory)
    if (visits?.data.records?.length)
        state.homeVisitRecords = visits.data.records.filter(
            (row) => row.visitor_pid > 0 && row.visitor_pid !== uid && row.visit_time > 0,
        )
    // Both stores replace the previous layout. Empty final packets also count.
    const bar = list('CSProtoShortcutDataSync').at(-1)
    if (bar) state.itemShortcuts = capturedShortcuts(state, bar.item_infos ?? [], now)
    const wheels = list('CSProtoAllRouletteInfoSync').at(-1)
    if (wheels) state.roulettes = capturedWheels(tables, state, wheels.roulettes ?? [], petIds, now)
    part(
        '零食袋',
        () => {
            const snackBags = {}
            let next = Number(state.nextItemGuid)
            for (const bag of rows('CSProtoAllSnackBagInfoSync', 'bags'))
                snackBags[bag.type] = {
                    type: bag.type,
                    num: bag.num,
                    items: Array.from({ length: 4 }, (_, index) => {
                        const { item_id = 0, item_num = 0 } = bag.items?.[index] ?? {}
                        if (!item_num || !tables.find('common_item', item_id))
                            return { item_id: 0, item_num: 0, source_stacks: [] }
                        return { item_id, item_num, source_stacks: [{ guid: String(next++), itemnum: item_num }] }
                    }),
                }
            return { snackBags, nextItemGuid: String(next) }
        },
        (draft) => snackBagsSnapshot(tables, draft, at),
    )
    restoreCapturedCard(tables, state, rows('CSProtoStandPlatesBagInfo', 'bags'), now, skipped)
    restoreCapturedTitles(tables, state, list('CSProtoTitleGetList').at(-1)?.infos ?? [], skipped)
    part('服装和角色皮肤', () => ({
        unlockedClothes: rows('SCProtoClothesInfoSync', 'unlock_clothes'),
        unlockedHeroSkins: Object.fromEntries(
            rows('SCProtoHeroSkinMessageSync', 'hero_skin_info').map((row) => [row.hero_id, row.skin_id ?? []]),
        ),
        petSkins: rows('CSProtoPetSkinInfoSync', 'skin_infos').map((row) => row.skin_id),
    }))
    part(
        'ESC 背景',
        () => ({
            escBackground: { unlocked: rows('SCProtoEscBackgroundUnlockBgs', 'unlock_bgs'), tabs: {}, active_tab: 1 },
        }),
        (draft) => escBackgroundUnlockSnapshot(tables, draft),
    )
    part(
        '聊天表情和气泡',
        () => {
            const emoji = first('CSProtoChatEmojiSync')
            if (!emoji) return
            const bubble = first('SCProtoChatBubbleSync'),
                background = first('SCProtoChatBackgroundSync'),
                defaults = new Set(
                    tables
                        .get('chat_emoji')
                        .filter((row) => row.isDefault === 1)
                        .map((row) => row.id),
                )
            return {
                chatEmoji: {
                    unlocked: (emoji.bags ?? []).map((row) => row.id).filter((id) => !defaults.has(id)),
                    collects: emoji.collects ?? [],
                    recent: emoji.lately_collects ?? [],
                },
                ...(bubble && { chatBubble: { use: bubble.use_bubble, unlocked: bubble.unlock_bubble ?? [] } }),
                ...(background && {
                    chatBackground: { use: background.use_background, unlocked: background.unlock_background ?? [] },
                }),
            }
        },
        (draft) => [
            chatEmojiSnapshot(tables, draft),
            chatBubbleSnapshot(tables, draft),
            chatBackgroundSnapshot(tables, draft),
        ],
    )
    part(
        '分享奖励',
        () => {
            const type = first('CSProtoShareFirstRewardSync')?.share_first_reward_type
            if (type) return { firstShareReward: { version: 1, type, time: at } }
        },
        (draft) => firstShareSnapshot(draft),
    )
    part(
        '首领首通宝箱',
        () => {
            const { byId } = bossFirstChestCatalogue(tables),
                chests = rows('CSProtoWorldBossChestInfoSync', 'chest_infos').filter((row) => byId.has(row.chest_id))
            return {
                bossFirstChests: byKey(
                    chests.map(({ chest_id, state: received = false }) => {
                        const { mapId, objectId } = byId.get(chest_id)
                        return {
                            chest_id,
                            map_id: mapId,
                            object_id: objectId,
                            group_root: String((3n << 56n) | BigInt(objectId)),
                            defeated_at: at,
                            received,
                            ...(received && { claimed_at: at }),
                        }
                    }),
                    'chest_id',
                ),
            }
        },
        (draft) => bossFirstChestInfo(tables, draft),
    )
    part(
        '活动副本',
        () => capturedRepeatEvent(tables, game.activities, capture.login, entry.time, skipped),
        (draft) => repeatSnapshot(draft, game.activities, at),
    )
    restoreCapturedRepeatTasks(game.activities, state, capture.login, entry.time, skipped)
    part(
        '地图难度',
        () => ({
            worldDifficulties: Object.fromEntries(
                rows('SCProtoWorldDifficultyInfo', 'infos').map(({ map_id, difficulty = 1, redpoints_info }) => [
                    map_id,
                    { difficulty, redpoints: (redpoints_info ?? []).map((row) => row.difficulty) },
                ]),
            ),
        }),
        (draft) => worldDifficultySnapshot(tables, draft),
    )
    part('阅读记录', () => ({ readingBooks: byKey(rows('CSProtoReadHandbookInfoSync', 'infos'), 'book_id') }))
    part('教学和引导记录', () => ({
        teachingRecords: rows('CSProtoTeachInfoSync', 'u32s'),
        openPages: rows('CSProtoOpenPageSync', 'u32s'),
    }))
    importStoryInstances(tables, state, instances)
    part('地图标记', () => capturedWorldMarks(tables, list('CSProtoWorldMapMarkListSync')))
    // Favorites keep their original duration. Clearing the favorite later
    // must still expire the mail at its original deadline.
    for (const mail of capture.mails) {
        if (mail.expire_time && !(mail.expire_time > mail.create_time)) {
            skipped.push(`邮件 ${mail.mail_id}（到期时间不晚于创建时间）`)
            continue
        }
        const entry = {
            guid: mail.mail_id,
            createtm: mail.create_time,
            effecttm: mail.expire_time ? mail.expire_time - mail.create_time : 0,
            ...(mail.visible_time && { visible_time: mail.visible_time }),
            sender_id: mail.sender_id ?? '',
            template_id: mail.template_id ?? 0,
            args: mail.args ?? [],
            title: mail.title ?? '',
            content: mail.content ?? '',
            reward: { rewards: mail.reward?.rewards ?? [] },
            category: mail.category ?? 0,
            ...(mail.gm_id !== undefined && { gm_id: mail.gm_id }),
            ...(mail.business_event_time !== undefined && { business_event_time: mail.business_event_time }),
            read: !!mail.read,
            fetch: !!mail.claimed,
            collect: !!mail.favorite,
        }
        if (mailEffectValid(entry, now)) state.mail.push(entry)
    }
    if ((capture.summary.total_visible_count ?? 0) > capture.mails.length)
        skipped.push('已领取的旧邮件（抓包里没有打开过邮箱）')
    if (state.achievements && achievementRecords.length)
        restoreCapturedProgress(tables, state, at, achievementCatalogue(tables), achievementRecords)
    restoreCapturedPetVitals(state, petVitals, skipped)
    return { state, uid, at, skipped }
}

// Set by this server, or only valid on the other one.
const accountFields = new Set([
    'id',
    'account',
    'zone_id',
    'home_lv',
    'offlinetm',
    'onlinetm',
    'is_busy',
    'lend_info',
    'team_id',
    'map_id',
    'deleted',
    'active_door_scene',
    'is_internal_account',
    'platform_account_id',
    'platform_online_id',
    'platform_type',
    'hero_gift_info',
])

function formations(managers, starter, heroes, pets) {
    const main = managers.find((row) => row.type === 1)
    if (!main) return starter
    return starter.map((manager) => {
        if (manager.type !== 1) return manager
        const groups = manager.groups.map((empty) => {
            const saved = main.groups?.find((group) => group.id === empty.id)
            if (!saved) return empty
            const heros = empty.heros.map((_, slot) => {
                const { hero_id, pet_id } = saved.heros?.[slot] ?? {}
                return {
                    hero_id: heroes.has(hero_id) ? hero_id : '0',
                    pet_id: heroes.has(hero_id) && pets.has(pet_id) ? pet_id : '0',
                }
            })
            const members = heros.map((row) => row.hero_id).filter((id) => id !== '0')
            return {
                ...empty,
                ...(saved.group_name && { group_name: saved.group_name }),
                heros,
                control: members.includes(saved.control) ? saved.control : (members[0] ?? '0'),
            }
        })
        const current = groups.find((group) => group.id === main.cur_group && group.control !== '0')?.id
        const cur_group = current ?? groups.find((group) => group.control !== '0')?.id
        if (cur_group === undefined) return manager
        const previous = groups.find((group) => group.id === main.last_group && group.control !== '0')
        return { ...manager, groups, cur_group, last_group: previous?.id ?? cur_group }
    })
}
function merged(messages, keys) {
    return Object.fromEntries(
        Object.entries(keys).map(([field, key]) => [
            field,
            Object.values(
                byKey(
                    messages.flatMap((data) => data[field] ?? []),
                    key,
                ),
            ),
        ]),
    )
}
// Puts the player where the capture has them, if that is an open field map.
function place(tables, state, capture, uid) {
    for (const { name, data } of [...capture.login, ...capture.later]) {
        if (name !== 'CSProtoWorldMapSync') continue
        const move = data.map_info?.players?.find((row) => row.player_id === uid)?.move?.[0]
        if (!move?.pos || tables.find('world_city', data.map_id)?.type !== 1) continue
        Object.assign(state.world, {
            map_id: data.map_id,
            pos: { x: move.pos.x ?? 0, y: move.pos.y ?? 0, z: move.pos.z ?? 0 },
            angle: move.angle ?? 0,
            area_id: move.area_id ?? state.world.area_id,
        })
        return
    }
}

// WorldCollectBuildData uses the inner GUID for the collection point and
// the outer GUID for the home-hub instance. Type 55 has no grid location.
function restoreCollectionSites(tables, draft, sites, skipped) {
    const home = draft.home,
        occupied = new Set(home.builds.map((b) => b.guid)),
        seen = new Set(),
        ambiguous = new Set()
    for (const site of sites.values()) {
        if (!site?.build_id) continue
        if (seen.has(site.guid)) ambiguous.add(site.guid)
        seen.add(site.guid)
    }
    for (const [guid, site] of sites) {
        if (!site?.build_id) continue
        if (
            !Number.isSafeInteger(guid) ||
            guid <= 0 ||
            guid >= 0xffffffff ||
            occupied.has(guid) ||
            ambiguous.has(site.guid)
        ) {
            skipped.push(`野外采集点 ${site.guid}（建筑编号无效或冲突）`)
            continue
        }
        const entry = {
            guid,
            collect_id: site.guid,
            build_id: site.build_id,
            items: site.items ?? [],
            start_time: 0,
            pet_guid: '0',
            product_infos: [],
        }
        try {
            // Use the same identity and drop checks as 6529. Never convert a
            // running production clock or assign its worker on capture import.
            validateCollectionStock(tables, draft, [{ type: 55, guid, entry, data: entry }])
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            skipped.push(`野外采集点 ${site.guid}（点位、建筑或库存与当前表不符）`)
            continue
        }
        ;(home.worldCollections ??= {})[site.guid] = entry
        home.nextBuildGuid = Math.max(home.nextBuildGuid, guid + 1)
    }
}

// 6102 carries counts per stored level, without instance GUIDs. A tier
// above the building's base proves an upgrade. Plain inventory remains
// uninstantiated, so it cannot grant a never-placed totem's attributes.
function restoreStoredTotems(tables, draft, rows, skipped) {
    const tiers = rows.filter((row) => row.level_counts?.some((entry) => entry.level > 1))
    if (!tiers.length) return
    const home = draft.home
    const levels = new Map()
    const monuments = [...(monumentLevels(tables)?.values() ?? [])].flatMap((rows) => [...rows.values()])
    for (const row of [...tables.get('home_totem'), ...monuments]) {
        let set = levels.get(row.build_id)
        if (!set) levels.set(row.build_id, (set = new Set()))
        set.add(row.lv)
    }
    const imported = new Map()
    for (const row of tiers) {
        const id = row.build_id,
            available = levels.get(id)
        if (!available) continue
        const building = tables.find('home_building', id)
        const counts = row.level_counts,
            base = building.level
        const reserved = imported.get(building.groupId) ?? 0
        const total = counts.reduce((sum, entry) => sum + entry.count, 0)
        const upgraded = counts.reduce((sum, entry) => sum + (entry.level > base ? entry.count : 0), 0)
        if (
            !counts.every(({ count, level }) => available.has(level) && Number.isSafeInteger(count) && count > 0) ||
            new Set(counts.map((r) => r.level)).size !== counts.length ||
            total !== row.total_num - (row.used_num ?? 0) ||
            reserved + total > buildingGroupLimit(tables, draft, building.groupId) ||
            home.nextBuildGuid + upgraded > 0xffffffff
        ) {
            skipped.push(`图腾或纪念碑 ${id}（等级或收纳数量与当前配置不符，仅保留库存数量）`)
            continue
        }
        imported.set(building.groupId, reserved + total)
        const stored = (home.storedBuilds ??= []),
            build_type = homeBuildingGroup(tables, building.groupId).type
        for (const { level, count } of counts) {
            if (level <= base) continue
            for (let i = 0; i < count; i++)
                stored.push({ guid: home.nextBuildGuid++, build_id: id, build_type, build_level: level, status: 1 })
        }
    }
}

function buildHome(tables, state, capture, ids, part, skipped, at) {
    const homes = capture.homes.map((data) => owned(data, ids)),
        head = homes.find((data) => data.home_level_new_base) ?? {}
    part('家园', () => {
        const draft = { ...structuredClone(state), home: undefined },
            home = ensureHome(tables, draft),
            level = head.home_level_new_base ?? {}
        delete home.experienceVersion
        delete home.experienceTotal
        Object.assign(home, {
            level: level.level || 1,
            exp: level.exp ?? 0,
            cropOptions: level.option_setting ?? 0,
            ...(head.home_name && { name: head.home_name }),
        })
        const builds = new Map(),
            sites = new Map()
        for (const data of homes) {
            for (const id of data.del_builds ?? []) {
                builds.delete(id)
                sites.delete(id)
            }
            for (const build of data.home_builds ?? []) {
                if (build.build_type === 55) sites.set(build.guid, build.collect_build_data)
                else if (build.locate?.block_id && tables.find('home_building', build.build_id))
                    builds.set(build.guid, build)
            }
        }
        if (builds.size) home.builds = [...builds.values()].map((build) => emptyBuild(tables, build, skipped))
        home.nextBuildGuid = Math.max(0, ...home.builds.map((row) => row.guid)) + 1
        if (sites.size) restoreCollectionSites(tables, draft, sites, skipped)
        if (builds.size || home.worldCollections)
            restoreHomeHubOrder(tables, home, homes.findLast((data) => data.home_hub)?.home_hub)
        if (head.builds?.length) {
            // The imported stock no longer counts the previous indoor layout.
            delete draft.homeHall
            home.inventory = head.builds.map(({ level_counts, build_bag_item, ...row }) => ({ ...row, unlock: true }))
            restoreStoredTotems(tables, draft, head.builds.map(capturedBuildingLevels), skipped)
        }
        const homeClock = capturedHomeClock(homes)
        if (homeClock) home.clock = homeClock
        home.shortcuts = (head.shortcut_bars ?? []).map((bar) => savedShortcut(bar))
        home.craftCounts = Object.fromEntries((head.formula ?? []).map((row) => [row.product_id, row.craft_count]))
        restoreRecentProduction(tables, home, builds, homes, skipped)
        // Only the unspent points are known. Those from levels that are missing
        // were spent; any beyond them were gained elsewhere.
        const point = head.technology?.point ?? 0,
            granted = tables
                .get('home_technology_level')
                .filter((row) => row.id <= draft.player.basic_info.lv)
                .reduce((sum, row) => sum + row.technologyCount, 0),
            wallet = draft.player.attr_infos.attrs.filter((row) => row.attr_id !== 205)
        if (point > granted) wallet.push({ attr_id: 205, attr_val: String(point - granted) })
        draft.player.attr_infos.attrs = wallet
        delete draft.technologyPointVersion
        home.technology = { levels: {}, spent: Math.max(0, granted - point) }
        for (const group of head.technology?.list ?? []) {
            for (const node of group.list ?? []) {
                if (node.subLevel > 0) {
                    home.technology.levels[node.subType] = {
                        level: node.subLevel,
                        lastTime: node.lastTime ?? 0,
                        isOpened: !!node.isOpened,
                    }
                } else if (
                    (node.subLevel ?? 0) === 0 &&
                    node.lastTime > 0 &&
                    tables.find('home_technology_tree', node.subType)?.category === group.type
                ) {
                    // A timestamp on an unlearned node is not a study or first-open receipt.
                    ;(home.technology.unlearnedTimes ??= {})[node.subType] = node.lastTime
                }
            }
        }
        if (head.tree) home.tree = { stage: head.tree.stage || 1, is_new: !!head.tree.is_new }
        const dorm = head.dorm ?? {}
        home.dorm = {
            hero_pajamas: dorm.hero_pajamas ?? [],
            back_ground_scene: { rewards: dorm.back_ground_scene?.rewards ?? [] },
            hero_back_ground: dorm.hero_back_ground ?? [],
        }
        ensureHomeFarmHouses(tables, draft)
        restoreFarmStorage(tables, draft, builds, skipped)
        restoreCapturedCrops(tables, draft, builds, skipped, at)
        technologyPayload(tables, draft)
        dormPayload(tables, draft)
        // Building a home also writes the wallet and a few markers beside it.
        return Object.fromEntries(
            Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(state[key])),
        )
    })
}
// HomeBuildPetCanteen.foods is the remaining stock. Pending servings
// are already deducted, and imported pets have no active work assignments.
function capturedCanteen(tables, build, skipped) {
    const saved = build.pet_canteen
    if (build.build_type !== 6 || !saved) return {}
    const config = tables.find('home_building', build.build_id)
    if (homeBuildingGroup(tables, config?.groupId)?.type === 6) {
        try {
            const stock = readCanteenFoodLedger(tables, { ...saved, foods: saved.foods ?? [] })
            return {
                pet_canteen: {
                    foods: [...stock].map(([itemid, itemnum]) => ({ itemtype: 3, itemid, itemnum })),
                    food_value: saved.food_value ?? 0,
                    pets: [],
                    food_extra_ids: [],
                    food_extra_values: [],
                },
            }
        } catch (error) {
            if (!(error instanceof GameError)) throw error
        }
    }
    skipped.push(`奇波餐桌 ${build.guid}（库存、饱腹总值或建筑类型与当前表不符）`)
    return {}
}

// The building, its place and what it has in store, without work in progress.
function emptyBuild(tables, build, skipped) {
    const { guid, build_id, build_type, build_level = 1, status = 1, locate, collect_build_data: collect } = build
    return {
        guid,
        build_id,
        build_level,
        build_type,
        status,
        station_pet_guid: '0',
        locate,
        ...capturedCanteen(tables, build, skipped),
        ...(build.crop_info && {
            crop_info: {
                field_type: build.crop_info.field_type ?? 0,
                water_num: 0,
                water_max: build.crop_info.water_max ?? 0,
                is_fixed: !!build.crop_info.is_fixed,
            },
        }),
        ...(collect?.guid && {
            collect_build_data: {
                guid,
                build_id,
                start_time: 0,
                pet_guid: '0',
                product_infos: [],
                items: collect.items ?? [],
                product_choose_id: collect.product_choose_id ?? 0,
                choose_time: '0',
            },
        }),
    }
}

// Levels are derived from the best values reached. A chain of tasks shows its
// current step, so every step before it was reached.
function handbook(tables, state, infos) {
    const best = { 13051: 'max_level', 13052: 'max_talent', 13127: 'max_favor' },
        recorded = new Set(state.recordPets),
        draft = { ...structuredClone(state), petHandbook: {}, petHandbookCasts: {} },
        rewarded = new Map()
    // Later rows replace earlier snapshots of the same species. A negative
    // ownership flag is not permission to synthesize a capture or report.
    const latest = new Map(infos.map((row) => [row.pet_id, row]))
    for (const { tasks = [], rewarded_lv = 1, ...row } of latest.values()) {
        const acquired = recorded.has(row.pet_id)
        if (!acquired && (row.had !== false || row.obtain_count || row.report_reward_times)) continue
        const plan = handbookPlan(tables, row.pet_id)
        if (!plan) continue
        const reached = {}
        for (const chain of plan.chains) {
            const task = tasks.find((value) => chain.some((step) => step.id === value.task_id)),
                step = chain.findIndex((value) => value.id === task?.task_id)
            if (step < 0) continue
            reached[chain[step].kind] = Math.max(
                task.count ?? 0,
                task.complete ? chain[step].target : 0,
                chain[step - 1]?.target ?? 0,
            )
        }
        const entry = (draft.petHandbook[row.pet_id] = { ...row, had: acquired, rewarded_lv: 1 })
        for (const [kind, field] of Object.entries(best)) entry[field] = reached[kind] ?? 0
        if (reached[13081]) draft.petHandbookCasts[row.pet_id] = reached[13081]
        rewarded.set(row.pet_id, rewarded_lv)
    }
    delete draft.petHandbookBonuses
    preparePetHandbook(tables, draft, { force: true })
    for (const [id, level] of rewarded)
        if (draft.petHandbook[id]) draft.petHandbook[id].rewarded_lv = Math.min(level, draft.petHandbook[id].lv)
    const { petHandbook, petHandbookCasts, petHandbookBonuses } = draft
    return { petHandbook, petHandbookCasts, petHandbookBonuses }
}

// 10400 replay receipts are independent of ordinary activity snapshots.
// Resolve the exact reward group before matching the type, never another season.
export function mergeActivityReplay(catalog, result, syncs) {
    for (const sync of syncs) {
        for (const replay of sync.replay_datas ?? []) {
            for (const { reward_id } of replay.rewards ?? []) {
                const reward = catalog.rewardById.get(reward_id)
                if (!reward) continue
                const entry = result[reward.groupId]
                if (!entry || entry.removedByCapture || entry.claims.includes(reward_id)) continue
                if (catalog.rows.some((row) => row.id === reward.groupId && row.type === replay.activity_type))
                    entry.claims.push(reward_id)
            }
        }
    }
}

function activities(game, syncs, daySyncs, trialSyncs, rosters, levels, at, uid, skipped) {
    const catalog = game.activities,
        result = {}
    for (const sync of syncs) {
        for (const row of sync.activitys ?? []) {
            const config = catalog.rows.find((value) => value.id === row.id)
            if (!config) continue
            const data = row.data ?? {},
                sign = data.sign ?? data.daily_sign ?? data.version_sign
            const previous = result[row.id]
            const entry = (result[row.id] = {
                opened: row.time || at,
                claims: capturedActivityClaims(config, row, previous),
                sign: { count: 0, time: 0, reward_count: 0 },
                ...(row.quick_unlock_status && { quick_unlock_status: row.quick_unlock_status }),
            })
            if (config.type === 300) restoreVersionPoints(catalog.versionPoints.get(row.id), entry, row, previous)
            if (config.type === 40) {
                const counts = capturedDoubleDrop(catalog, row, previous, at, skipped)
                if (counts) entry.doubleDrop = counts
            }
            if (config.type === 60) importGrowupBook(catalog.growup, entry, config.systemId, data.grow_up, uid, skipped)
            if (config.type === 150 && data.activity_follow)
                entry.follow = {
                    claimed_click_ids: [],
                    claimed_sdk_ids: [],
                    claimed_types: [],
                    ...data.activity_follow,
                }
            if (config.type === 30)
                entry.submissions = (data.submit_item_task?.data_list ?? [])
                    .filter((value) => value.state === 2)
                    .map((value) => value.id)
            if (sign) {
                if (config.type === 1)
                    entry.sign = {
                        count: sign.count ?? 0,
                        time: sign.time ?? 0,
                        reward_count: sign.reward_count ?? 0,
                        hidden: !sign.show,
                    }
                else if (config.type === 3) entry.sign = capturedAttendance(sign, true)
                else if (config.type === 4) entry.versionSign = capturedAttendance(sign, false)
            }
        }
        // GameEventStore applies del_activitys after the payload of the same
        // packet. A later explicit activity row can bring it back.
        for (const id of sync.del_activitys ?? []) {
            if (!catalog.removableCards.has(id)) continue
            const entry = (result[id] ??= { claims: [], sign: { count: 0, time: 0, reward_count: 0 } })
            entry.removedByCapture = true
        }
    }
    mergeActivityReplay(catalog, result, syncs)
    importPermanentProgress(catalog, result, rosters, levels, uid, skipped)
    importCultTrialHistory(catalog, result, trialSyncs, skipped, uid, at)
    const seven = catalog.rows.find((row) => row.type === 70)
    if (daySyncs.length && seven) {
        // NDaysActivityStore merges each 10772 by target and total ID. A
        // partial push need not contain unlock_day or repeat earlier rows.
        const model = catalog.ndayModel(seven)
        const targetIds = new Set(model.targets.map((row) => row.id))
        const totalIds = new Set(catalog.tables.get('seven_day_target_reward').map((row) => row.id))
        const targets = new Map(),
            totals = new Set()
        let day = 1
        for (const data of daySyncs) {
            // The recorder expands an absent optional unlockDay to zero.
            // A later partial update cannot rewind this permanent activity.
            if (Number.isInteger(data.unlock_day) && data.unlock_day > day)
                day = Math.min(model.lastDay, data.unlock_day)
            for (const row of data.target_infos ?? []) {
                if (!targetIds.has(row.id)) continue
                const previous = targets.get(row.id)
                const status = row.state ?? 0,
                    progress = row.progress ?? 0
                if (
                    ![0, 1, 2].includes(status) ||
                    !Number.isSafeInteger(progress) ||
                    progress < 0 ||
                    progress > 0xffffffff
                )
                    continue
                targets.set(row.id, {
                    id: row.id,
                    state: Math.max(status, previous?.state ?? 0),
                    progress: Math.max(progress, previous?.progress ?? 0),
                })
            }
            for (const row of data.total_infos ?? []) if (totalIds.has(row.id) && row.state === 2) totals.add(row.id)
        }
        const ordered = [...targets.values()].sort((a, b) => a.id - b.id)
        const done = (status) => ordered.filter((row) => row.state >= status).map((row) => row.id)
        const start = result[seven.id]?.opened
        const opened = start && catalog.day(at) - catalog.day(start) + 1 >= day ? start : at - (day - 1) * 86400
        result[seven.id] = {
            claims: [],
            sign: { count: 0, time: 0, reward_count: 0 },
            ...result[seven.id],
            opened,
            nday_claims: done(2),
            nday_finished: done(1),
            nday_totals: [...totals].sort((a, b) => a - b),
            nday_progress: Object.fromEntries(
                ordered.filter((row) => row.progress).map((row) => [row.id, row.progress]),
            ),
        }
    }
    return result
}
function dailyActive(tables, login, at) {
    if (!login.some((row) => row.name === 'CSProtoDailyActiveInfoSync')) return
    // Keep the capture's own calendar keys and mark this login day only.
    // Importing period totals must not replay catches, kills or pass events.
    const draft = {}
    observeActiveSession(tables, draft, at)
    const { dailyActive: ledger } = draft
    const { byId } = activeCatalogue(tables)
    const apply = (info, type) => {
        const row = byId.get(info.task_id)
        if (!row || (type !== undefined && row.taskType !== type)) return
        const group = row.taskType === 1 ? ledger.day : ledger.week
        const status = info.task_status ?? 0
        const count = info.task_value ?? 0
        if (![0, 1, 2].includes(status) || !Number.isSafeInteger(count) || count < 0) return
        const program = row.conditionProgram
        if (program.ast?.type === 'leaf' && program.leaves[0].sourceKey === 'period-counter') {
            const amount = status ? row.para : Math.min(count, row.para)
            group.counts[row.kind] = Math.max(group.counts[row.kind] ?? 0, amount)
        }
        if (status === 2 && !group.claimed.includes(row.id)) group.claimed.push(row.id)
        if (status && !group.notices.includes(row.id)) group.notices.push(row.id)
    }
    for (const { name, data } of login) {
        if (name === 'CSProtoActiveTaskComplete') {
            for (const info of data.task_infos ?? []) apply(info)
        } else if (name === 'CSProtoDailyActiveInfoSync') {
            for (const update of data.group_infos ?? []) {
                if (![1, 2].includes(update.task_type)) continue
                const group = update.task_type === 1 ? ledger.day : ledger.week
                if (update.active_value !== undefined) group.active = update.active_value
                if (update.active_value === 0) group.rewardIds = []
                for (const id of update.reward_ids ?? []) if (!group.rewardIds.includes(id)) group.rewardIds.push(id)
                for (const info of update.task_infos ?? []) apply(info, update.task_type)
            }
        }
    }
    return { dailyActive: ledger }
}
// AbbysLevelData.Populate clears the level, reward and prior-team caches
// on each complete 11450. Never merge across rotations or start a live run.
function capturedAbyss(snapshot, state, heroIds) {
    if (!snapshot) return
    const identities = new Map(heroIds)
    // Captured heroes use running numbers. A copy retains the same low 56
    // bits, so it must follow the permanent hero's configuration-based GUID.
    for (const [before, after] of heroIds) identities.set(abyssHeroGuid(before), abyssHeroGuid(after))
    const data = owned(snapshot, identities)
    const teams = data.last_rotation_heros ?? []
    const lastTeam = rotationTeam(
        state,
        teams.map((row) => ({ ...row, heros: row.heros ?? [] })),
    )
    const levels = (rows) =>
            byKey(
                (rows ?? []).filter((row) => row.passed || row.star_num),
                'cur_level',
            ),
        claims = (info) => (info?.reward_list ?? []).filter((row) => row.reward_flag).map((row) => row.stage_num),
        mode = (name) => ({
            levels: levels(data[name + '_mode_info']),
            starClaims: claims(data[name + '_star_reward_info']),
        })
    return {
        modes: { 1: mode('newer'), 2: mode('persistent') },
        ...(data.rotation_id && {
            rotation: { id: data.rotation_id, ...mode('rotation') },
            ...(lastTeam.length && { lastRotationHeroes: lastTeam }),
            ...(data.inherit_notify_flag &&
                data.rotation_mode_info?.some((row) => row.passed && row.inherited) && { inheritNotify: true }),
            ...(data.rotation_remind_mail_sent_rotation_id && {
                rotationRemindMailSentRotationId: data.rotation_remind_mail_sent_rotation_id,
            }),
        }),
        maxRotation3starCount: data.max_rotation_3star_count ?? 0,
        ...(data.last_challenge_mode && { lastChallengeMode: data.last_challenge_mode }),
    }
}
function letters(tables, syncs, uid) {
    const result = {}
    for (const row of syncs.flatMap((data) => data.mail_tab ?? []).flatMap((tab) => tab.contents ?? []))
        result[row.mail_id] = {
            mail_id: row.mail_id,
            hero_id: heroGuid(row.hero_id, uid),
            timestamp: row.timestamp ?? 0,
            latest_read: !!row.latest_read,
            reply: row.reply ?? [],
            reward: row.reward ?? [],
            args: row.args ?? [],
        }
    return { version: 1, letters: result, revision: 0 }
}
