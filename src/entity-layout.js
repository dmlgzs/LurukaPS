// Tables and columns come exclusively from this registry, never from save keys.
// Nullable columns represent an absent property. Explicit nulls and legacy
// values of a different wire type retain their exact shape in extra.
import { equalData } from './plain-data.js'
import { isDeepStrictEqual } from 'node:util'
import { worldDelta, reinsertedWorldKeys } from './world-object-draft.js'
import { splitPity, joinPity } from './gacha-storage.js'
import { activityOwner, activityRows, joinActivities, seasonRows, joinSeasons } from './activity-storage.js'
import { indexRoster } from './roster-index.js'
import { petDelta } from './roster-draft.js'
import { createHomeIndexes, workDeadline, queueDeadline, collectionDeadline, ranchDeadline } from './home-deadlines.js'
import {
    compactBindings,
    restoreBindings,
    shareBindings,
    bindingFlags,
    accessorySlot,
    heroList,
} from './binding-layout.js'
import { changedRows, publishRows, managedFields, readDraftField } from './dirty-rows.js'
import { coreDelta } from './player-core-layout.js'

function collection(table, options) {
    const fields = []
    for (const type of ['integer', 'text', 'flag', 'json']) {
        for (const name of options[type]?.split(' ') ?? []) {
            const [field, column = field] = name.split(':')
            const [prefix, leaf] = field.split('.')
            fields.push({ field: leaf ?? field, parent: leaf ? prefix : null, column, type })
        }
    }
    if (options.deadline) fields.push({ column: 'next_at_s', type: 'integer', derive: options.deadline })
    return { table, fields, ...options }
}
const layouts = new Map([
    [
        'pets',
        collection('pets', {
            key: 'guid',
            array: true,
            integer:
                'config_id feature color lv rank exp base_lv favor_lv favor_val box_id type satiety_val roulette_pos gene_state grade work_status capacity_id daily_favor_count daily_favor_time speed wear_skin_id customized_id colorful special catch_item',
            flag: 'is_lock can_not_release',
            text: 'pet_name hero_id:hero_guid soul_link_level origin_key work_build',
            json: 'gene_infos comprehension inherent_skills labor_infos talent_id daily_favor_val appearance',
        }),
    ],
    [
        'petHandbook',
        collection('pet_handbook', {
            integer:
                'pet_id lv exp rewarded_lv max_level max_talent total_exp max_favor obtain_count source report_reward_times',
            json: 'colors colorfuls tasks completed_tasks',
        }),
    ],
    [
        'worldObjects',
        collection('world_objects', {
            dimensions: { map_id: (key) => (key.includes(':') ? numericPart(key.slice(0, key.indexOf(':'))) : null) },
            integer: 'obj_id last_reward_step time:time_s next_time:next_time_s',
            flag: 'complete active discovered',
            json: 'state_data pos claims expand_data',
        }),
    ],
    [
        'storyWatches',
        collection('stories', {
            integer: 'story_id story_type tag first_time:first_time_s last_time:last_time_s click_count',
            flag: 'full_watch',
        }),
    ],
])

const tables = new Map()
// Physical table keys must not depend on which child layout registers first.
const guidTables = new Set(['heroes', 'pets', 'items', 'pet_eggs', 'equipments', 'home_buildings'])
export function checkStorageKeys(db) {
    const query = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').pluck()
    function check(table, expected) {
        const actual = query.all(table).join(',')
        if (actual !== expected)
            throw Error(`Unexpected v5 primary key for ${table}: expected ${expected}, got ${actual || 'none'}`)
    }
    check('accounts', 'id')
    check('players', 'account_id')
    for (const [table, { pk }] of tables) check(table, 'account_id,kind,' + pk)
    check('combat_states', 'account_id,kind,entity_key')
    check('receipts', 'account_id,domain,source_key')
    check('player_extensions', 'account_id,namespace,source_key')
}
// Materialize only proven components of existing business keys. The raw
// key still distinguishes legacy values and is never rebuilt from a label.
function numericPart(key) {
    const value = Number(key)
    return Number.isSafeInteger(value) && value >= 0 && String(value) === key ? value : null
}
function register(name, spec) {
    const t = spec.table
    if (!tables.has(t)) {
        const pk = guidTables.has(t) ? 'guid' : t === 'gacha_history' ? 'record_id' : 'source_key'
        tables.set(t, { pk, columns: new Map(), names: [] })
    }
    const table = tables.get(t)
    table.names.push(name)
    spec.pk = table.pk
    spec.path = name.split('.')
    for (const column of Object.keys(spec.dimensions ?? {})) table.columns.set(column, 'integer')
    for (const { column, type } of spec.fields) {
        const previous = table.columns.get(column)
        if (previous && previous !== type) throw Error('Conflicting storage column ' + column)
        table.columns.set(column, type)
    }
}
function add(name, table, options = {}) {
    if (layouts.has(name)) throw Error('Duplicate layout ' + name)
    layouts.set(name, collection(table, options))
}
// Auxiliary facts can outlive the pet or egg. Their distinct kinds preserve
// these GUIDs and their own ordering without inventing permanent instances.
add('petProvenance.entries', 'pets', { wrap: 'provenance', json: 'provenance' })
add('petSatietyBalances.pets', 'pets', { wrap: 'satiety_detail', json: 'satiety_detail' })
add('petSkillRolls', 'pets', { wrap: 'skill_rolls', json: 'skill_rolls' })
add('petSkins', 'pets', { array: true, wrap: 'skin_id', integer: 'skin_id' })
add('recordPets', 'pet_handbook', { array: true, wrap: 'pet_id', integer: 'pet_id' })
add('petEggs', 'pet_eggs', {
    array: true,
    key: 'guid',
    numeric: true,
    integer: 'configid:config_id hatch_state catch_card_id',
    flag: 'lock_state',
    text: 'hatch_build_guid',
    json: 'egg_affix',
})
add('eggGenerationSeeds', 'pet_eggs', { wrap: 'seed_text', text: 'seed_text' })
add('eggGenerationVersions', 'pet_eggs', { wrap: 'seed_version', integer: 'seed_version' })
add('eggOutcomes', 'pet_eggs', { wrap: 'outcome', json: 'outcome' })
add('storyIds', 'stories', { array: true, wrap: 'story_id', integer: 'story_id' })
add('worldDiscoveredObjects', 'world_objects', {
    array: true,
    integer: 'map_id obj_id',
    identity: ['map_id', 'obj_id'],
})
add('world.points', 'world_progress', { array: true, wrap: 'point_id', integer: 'point_id' })
add('worldHistory', 'world_progress', { array: true, integer: 'map_id point_id area_id', json: 'pos' })
add('worldMarks', 'world_progress', { array: true, identity: ['guid'], integer: 'map_id area_id mark_id' })
add('worldCollectedIds', 'world_progress', { array: true, wrap: 'mark_id', integer: 'mark_id' })
add('exploration.map_info', 'world_progress', {
    array: true,
    identity: ['map_id'],
    integer: 'map_id lv exp time:time_s',
    json: 'rewards',
})
add('exploration.mission_info', 'world_progress', {
    array: true,
    identity: ['exploration_id'],
    integer: 'exploration_id num:progress',
    flag: 'complete',
})
for (const name of [
    'worldEvents',
    'worldDifficulties',
    'worldEventAdmissions',
    'worldObjectAoi.agents',
    'regionalPuzzleExploration.entries',
    'regionalPlayableExploration.entries',
    'worldEnemyRespawns.entries',
    'ecology.events',
    'sceneFirstVisits.maps',
]) {
    add(name, 'world_progress', {
        integer: 'map_id area_id difficulty next_trigger_time:next_at_s',
        flag: 'claimed activated unlocked',
        json: 'redpoints',
    })
}

// Manager heads retain whether groups was present. Group IDs are scoped by manager type.
function splitFormations(managers) {
    const rows = []
    for (const manager of managers) {
        const { groups, ...head } = manager
        if (Array.isArray(groups)) head.groups = []
        else if (groups !== undefined) head.groups = groups
        rows.push({ ...head, row_kind: 'manager' })
        for (const group of groups ?? []) rows.push({ ...group, manager_type: manager.type, row_kind: 'group' })
    }
    return rows
}
function joinFormations(rows) {
    const result = []
    for (const { row_kind, ...entry } of rows) {
        if (row_kind === 'manager') result.push(Array.isArray(entry.groups) ? { ...entry, groups: [] } : entry)
        else {
            const { manager_type, ...group } = entry
            const current = result.at(-1)
            if (row_kind !== 'group' || !current?.groups || current.type !== manager_type)
                throw Error('Orphan formation')
            current.groups.push(group)
        }
    }
    return result
}
add('player.heros_info.heros', 'heroes', {
    key: 'guid',
    array: true,
    integer:
        'conf_id hero_lv hero_exp hero_rank hero_star hero_grade type favorability_lv favorability_exp hero_skin dorm_id daily_gift_num wguid',
    text: 'trial_pet hero_rank_reward pet_id',
    json: 'system_skill_levels rune_ids store_favor_rewards appearance oguid',
})
add('player.sbag_infos.items', 'items', {
    key: 'guid',
    array: true,
    integer: 'itemid:item_id itemnum:quantity itemtype:item_type deadtime:deadtime_s',
})
for (const path of ['player.soulessence_infos.soulessences', 'ornaments'])
    add(path, 'equipments', {
        key: 'guid',
        numeric: true,
        array: true,
        integer: 'id:config_id lv rank advance exp group:group_id score ele_group grade quality',
        flag: 'lock:locked',
        text: 'wear_hero',
        json: 'infos affixes',
    })
add('player.group_mgrs', 'formations', {
    array: true,
    split: splitFormations,
    join: joinFormations,
    id: (r) => (r.row_kind === 'manager' ? 'm:' + r.type : r.manager_type + ':' + r.id),
    integer: 'manager_type id:group_id cur_group last_group src type',
    text: 'row_kind group_name control:control_guid pet_duel_group_info',
    json: 'heros:slots',
})
add('gacha.history', 'gacha_history', {
    key: 'record_id',
    array: true,
    integer: 'pool_id gacha_type',
    text: 'gacha_time',
    json: 'item:items',
})
add('gacha.pools', 'gacha', {
    split: splitPity,
    join: joinPity,
    nested: 'gacha_pool',
    integer:
        'gacha_type self_choose_item_id pity_count gacha_pool.pool_id:pool_id gacha_pool.pool_draw_count:pool_draw_count gacha_pool.received_stage_count:received_stage_count gacha_pool.draw_up_hero_count:draw_up_hero_count gacha_pool.received_up_count:received_up_count',
    text: 'last_record_id gacha_pool.last_gacha_time:last_gacha_time',
    flag: 'gacha_pool.received_self_choose:received_self_choose inheritance_initialized is_completed',
    json: 'pity guarantee_groups gacha_pool.triggered_special_rules:triggered_special_rules gacha_pool.aimed_item_ids:aimed_item_ids links',
})
add('gacha.hero_counts', 'gacha', { wrap: 'hero_count', integer: 'hero_count' })
add('mall.localOrders', 'mall', {
    integer: 'purchase_sdk_id count created_at:created_at_s',
    text: 'id:order_id mode product_id requested_amount fingerprint',
    json: 'recharge monthly gift battlepass',
})
add('mall.recharges', 'mall', {
    array: true,
    identity: ['purchase_sdk_id'],
    integer: 'purchase_sdk_id count',
    text: 'first_recharge_time',
})
add('mall.popupQueue', 'mall', {
    array: true,
    identity: ['popup_id'],
    integer: 'popup_id pay_source purchase_sdk_id',
    json: 'monthly_card_data:popup_data',
})
for (const path of ['mall.purchases', 'shopPurchases']) add(path, 'mall', { integer: 'period count' })

// Register children before their parent. The parent row contains only the
// remaining metadata, never a second copy of child collections.
function header(path, table, options = {}) {
    add(path, table, { ...options, single: true, split: (value) => ({ head: value }), join: (rows) => rows.head })
}
add('tasks', 'tasks', {
    array: true,
    identity: ['task_id'],
    integer: 'task_id status start_time:start_time_s final_time:final_time_s',
    flag: 'client_trace',
    json: 'nodes finish_nodes reward_nodes extern_params objs',
})
add('taskRecords', 'tasks', {
    array: true,
    identity: ['task_id'],
    integer: 'task_id count:completed_count time:completed_at_s',
})
add('taskItems', 'tasks', { array: true, identity: ['item_id'], integer: 'item_id item_num' })
add('taskEpochs', 'tasks', { wrap: 'epoch', integer: 'epoch' })
for (const name of [
    'taskTraceChoices',
    'taskEventRecoveries',
    'taskTimeReports',
    'taskGoalOverrides',
    'taskPetChoices',
    'taskBranchChoices',
])
    add(name, 'tasks', { wrap: 'task_params', json: 'task_params' })
add('achievements.entries', 'achievements', {
    dimensions: { achievement_id: numericPart },
    integer: 'value finishTime:finish_time_s',
    flag: 'claimed',
    json: 'leafCounts:leaf_counts',
})
header('achievements', 'achievements', { integer: 'lastAwardPoint:last_award_point' })
add('home.inventory', 'home', {
    array: true,
    identity: ['build_id'],
    integer: 'build_id total_num used_num',
    flag: 'unlock:unlocked',
})
add('home.technology.levels', 'home', {
    integer: 'level:technology_level lastTime:last_time_s',
    flag: 'isOpened:unlocked',
})
add('home.wishlist', 'home', { array: true, json: 'items' })
add('homeExchange.history', 'home', { array: true, integer: 'history_time profit settle_num extra_num' })
// Project only recorded clocks. The producer owns eligibility, RNG and
// settlement; no offline scan is allowed to advance a crop or shipment.
const schedules = ['home.perennialWaterSchedule', 'home.dnaTreeSchedule']
for (const name of schedules)
    header(name, 'home', { integer: 'version:clock_version next_at:next_at_s', json: 'entries:details' })
add('homeExchange.box', 'home', {
    array: true,
    integer: 'day shippingAt:next_at_s settleAt:settle_at_s id:goods_id num unitPrice:unit_price',
    json: 'items',
})
add('homeExchange.shipments', 'home', { array: true, integer: 'day settleAt:next_at_s', json: 'items' })
add('home.dnaTrees.counters', 'home', { wrap: 'details', json: 'details' })
for (const name of ['home.craftCounts', 'home.cookCounts', 'home.workStates.managed', 'home.dormTopics.heroes'])
    add(name, 'home', { wrap: 'details', json: 'details' })
add('home.stationPets', 'home', { array: true, wrap: 'station_pet_guid', text: 'station_pet_guid' })
for (const path of ['home.builds', 'home.storedBuilds'])
    add(path, 'home_buildings', {
        array: true,
        key: 'guid',
        numeric: true,
        integer: 'build_id build_level build_type status work_epoch next_at_s',
        flag: 'stored',
        text: 'station_pet_guid',
        json: 'locate product production_queue workers crop_info ranch collect_build_data pet_canteen auto_info dorm hatch specials',
    })
add('home.dnaTrees.roots', 'home_buildings', {
    integer: 'seed_id cycle ready:ready_at_s water_at:water_at_s entropy',
    json: 'generated',
})
for (const name of ['home.worldCollections', 'home.cropOutcomes'])
    add(name, 'home_buildings', { integer: 'build_id start_time end_time', json: 'product_infos drops product_pets' })
add('home.productionJobs', 'home_buildings', {
    wrap: 'production_queue',
    json: 'production_queue',
    deadline: queueDeadline,
})
add('home.ranches', 'home_buildings', {
    integer: 'build_id start_time end_time',
    json: 'product_infos drops product_pets',
    deadline: ranchDeadline,
})
add('home.collectionProduction', 'home_buildings', { json: 'clocks', deadline: collectionDeadline })
header('homeEmptyWorkProgress', 'home', { integer: 'revision:revision_no nextAt:next_at_s', json: 'active' })
header('home', 'home', {
    deadline: workDeadline,
    integer: 'level exp stage levelRewardedThrough:level_rewarded_through',
    text: 'name experienceTotal:experience_total',
    json: 'tree shortcuts settings productionWork:work_policy',
})
header('homeExchange', 'home')
header('homeWishlistIdentity', 'home')
// Scores are signed Int64 wire strings. Never send them through a JS
// Number or SQLite numeric affinity. Keep the original period key and order.
const rankKind = 'cultRankProgress'
function splitRank(ledger) {
    const periods = ledger?.periods
    if (!periods || typeof periods !== 'object' || Array.isArray(periods)) return { head: { ledger } }
    const { periods: _, ...meta } = ledger
    const entries = Object.entries(periods)
    return {
        head: { ledger: meta, periodCount: entries.length },
        ...Object.fromEntries(entries.map(([key, row]) => ['p:' + key, row])),
    }
}
function joinRank(rows) {
    const head = rows.head,
        keys = Object.keys(rows)
    if (!head || !Object.hasOwn(head, 'ledger') || keys.length !== 1 + (head.periodCount ?? 0))
        throw Error('Incomplete cultivation rank records')
    if (head.periodCount === undefined) return head.ledger
    const periods = {}
    for (const key of keys) {
        if (key === 'head') continue
        if (!key.startsWith('p:')) throw Error('Invalid cultivation rank key')
        Object.defineProperty(periods, key.slice(2), {
            value: rows[key],
            enumerable: true,
            configurable: true,
            writable: true,
        })
    }
    return { ...head.ledger, periods }
}
add(rankKind, 'activities', {
    split: splitRank,
    join: joinRank,
    integer: 'activity_id start_time:cycle_start_s end_time:cycle_end_s last_instance last_time:last_time_s',
    text: 'best_score last_score period_key',
})
// Early v5 candidates have a narrower CHECK(kind) and still own the
// inline ledger. Select once by schema, never based on missing scores.
export function rankReader(db) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('activities') WHERE name='best_score'").get()) return
    const spec = layouts.get(rankKind)
    const cols = [...spec.fields.map((f) => f.column), 'extra']
    const query = db
        .prepare(
            `SELECT p.account_id,a.source_key,${cols.map((k) => 'a.' + k)}
        FROM players p LEFT JOIN activities a ON a.account_id=p.account_id AND a.kind='cultRankProgress'
        ORDER BY p.account_id,a.ordinal`,
        )
        .raw()
    return function* () {
        const rows = query.all()
        for (let i = 0; i < rows.length;) {
            const start = i,
                id = rows[i][0]
            while (i < rows.length && rows[i][0] === id) i++
            const end = i
            yield {
                account_id: id,
                read: () => {
                    if (rows[start][1] === null) return undefined
                    const data = Object.create(null)
                    for (let j = start; j < end; j++) data[rows[j][1]] = decode(spec, rows[j][1], rows[j].slice(2))
                    return joinRank(data)
                },
            }
        }
    }
}
add('activities', 'activities', {
    dimensions: { activity_id: (key) => numericPart(activityOwner(key)) },
    entries: activityRows,
    join: joinActivities,
    integer: 'opened:opened_at_s level exp progress score next_at_s',
    flag: 'claimed',
    json: 'claims:reward_flags',
})
for (const name of [
    'journey.targets',
    'journey.tasks',
    'battlePass.seasons',
    'noviceTasks.completedTasks',
    'noviceTasks.claimedTasks',
    'noviceTasks.claimedGroups',
]) {
    add(name, 'activities', {
        ...(name === 'battlePass.seasons'
            ? {
                  entries: seasonRows,
                  join: joinSeasons,
                  dimensions: {
                      cycle_start_s: (key) => numericPart(key.split(':')[1]),
                      season_id: (key) => numericPart(key.split(':')[0]),
                  },
              }
            : {}),
        integer: 'level exp value:progress score',
        flag: 'complete claimed',
        json: 'condition_values',
    })
}
for (const name of ['journey', 'noviceTasks', 'battlePass', 'repeatEvent']) header(name, 'activities')
add('dailyActive', 'activities', {
    single: true,
    entries: (value) => seasonRows({ head: value }),
    join: (rows) => joinSeasons(rows).head,
    json: 'condition_values',
})
for (const name of [
    'playableEnemies',
    'playableFinishes',
    'playableSaves',
    'playableRuns',
    'kiboDuelGroups',
    'kiboDuelRecords',
    'storyCampaignClears',
    'weeklyDungeonRecords',
    'materialDungeonRecords',
    'entrust.records',
    'entrust.starRewards',
    'abyss.modes',
    'rebornDoors',
    'acceptedCultTrials',
    'kiboDuelAreas',
]) {
    add(name, 'dungeons', {
        integer:
            'map_id dungeon_id group_id difficulty_id phase wave star success_count start_time:start_at_s end_time:end_at_s',
        flag: 'first_reward_claimed',
        text: 'success_time clearance_time source_sha256 config_fingerprint',
        json: 'roster stage_state objectives proofs spawn_info task_proof',
    })
}
for (const name of [
    'entrust',
    'abyss',
    'abyssRun',
    'cultTrial',
    'storyCampaign',
    'weeklyDungeonQuota',
    'crisisDungeons',
    'cultPresentationLoginRecovery',
])
    header(name, 'dungeons', {
        ...(name === 'entrust' ? { nested: 'run' } : {}),
        integer:
            name === 'entrust'
                ? 'run.map_id:map_id run.dungeon_id:dungeon_id run.instance_id:instance_id run.difficulty_id:difficulty_id run.star:star run.start_time:start_at_s run.end_time:end_at_s run.status:status'
                : 'map_id dungeon_id instance_id group_id difficulty_id phase wave star start_time:start_at_s end_time:end_at_s',
        json:
            name === 'entrust'
                ? 'run.return_world:return_world run.roster:roster run.objectives:objectives run.proofs:proofs'
                : 'run:stage_state roster objectives proofs',
    })
header('gacha', 'gacha', { text: 'nextRecordId:next_record_id' })
const novicePack = 'mall.novicePack'
header(novicePack, 'mall', {
    integer: 'id:pack_id groupId:group_id goodsId:goods_id status:pack_status',
    text: 'orderId:order_id',
    json: 'loginDays:login_days claimedIds:claimed_ids',
})
header('mall', 'mall', { json: 'reddots' })
header('monthlyCard', 'mall')

// Older v5 files constrain kind to their original names. Keep writing
// their metadata through extensions until an offline export and import.
const originalLayouts = new Map(layouts)
add('worldEnemyRespawns.by_map', 'world_progress', { wrap: 'enemy_ids', json: 'enemy_ids' })
header('worldEnemyRespawns', 'world_progress', {
    integer: 'revision next_check:next_at_s observed_map:map_id',
    json: 'pending_maps blocked_maps',
})
header('worldDailyCollectionClock', 'world_progress', { integer: 'next_time:next_at_s' })
header('worldHabitatRuntime', 'world_progress', { integer: 'map_id scene_epoch' })
header('worldEventAdmissionOrder', 'world_progress', { wrap: 'admission_order', integer: 'admission_order' })
header('worldObjectAoi', 'world_progress', { text: 'connection_hash', json: 'scene' })
header('ecology', 'world_progress', { integer: 'refreshed_at:time_s', json: 'visible' })
for (const path of ['sceneFirstVisits', 'exploration', 'regionalPuzzleExploration', 'regionalPlayableExploration'])
    header(path, 'world_progress', { integer: 'revision' })

// The notifier compares the exact serialized text, including key order.
const tourSignature = 'kiboTourPresentationSignature'
header(tourSignature, 'activities', { wrap: 'tour_signature', text: 'tour_signature' })

export function writableLayouts(db, typedRank) {
    const has = db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?')
    const plan = new Map(has.get('world_progress', 'scene_epoch') ? layouts : originalLayouts)
    if (!typedRank) plan.delete(rankKind)
    if (!has.get('activities', 'tour_signature')) plan.delete(tourSignature)
    if (!has.get('mall', 'pack_status')) plan.delete(novicePack)
    if (!has.get('home', 'clock_version'))
        for (const name of [
            ...schedules,
            'homeExchange.box',
            'homeExchange.shipments',
            'home.dnaTrees.counters',
            'home.dnaTrees.roots',
        ])
            plan.delete(name)
    return plan
}

layouts.get(heroList).fields.push({ field: bindingFlags, column: 'binding_flags', type: 'integer' })
layouts.get('ornaments').fields.push({ field: accessorySlot, column: 'slot_no', type: 'integer' })
for (const [name, spec] of layouts) register(name, spec)
const keyOf = (spec, value, key) => {
    if (spec.id) return spec.id(value)
    if (spec.identity) return spec.identity.map((f) => value[f]).join(':')
    if (!spec.key) return key
    const id = value[spec.key]
    if (
        (spec.numeric ? !Number.isSafeInteger(id) : typeof id !== 'string') ||
        !/^(0|[1-9]\d*)$/.test(id) ||
        BigInt(id) > 0xffffffffffffffffn
    )
        throw Error('Invalid ' + spec.table + ' identity')
    return String(id)
}
export function createCollections(db) {
    for (const [table, { pk, columns, names }] of tables) {
        const fields = Array.from(columns, ([column, type]) => {
            if (type === 'json') return column + ' TEXT CHECK(' + column + ' IS NULL OR json_valid(' + column + '))'
            if (type === 'flag') return column + ' INTEGER CHECK(' + column + ' IN (0,1))'
            return column + (type === 'text' ? ' TEXT' : ' INTEGER')
        })
        // Pet skill and aptitude columns commonly exceed a 4 KiB index
        // page's local payload. Keep the same composite key as a secondary
        // index, leaving the full record on the wider table leaf.
        const layout = table === 'pets' ? '' : ' WITHOUT ROWID'
        db.exec(`CREATE TABLE ${table}(
        account_id INTEGER NOT NULL REFERENCES players(account_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN (${names.map((n) => "'" + n + "'")})),
        ${pk} TEXT NOT NULL,ordinal INTEGER NOT NULL,${fields.join(',')},
        extra TEXT CHECK(extra IS NULL OR json_valid(extra)),
        PRIMARY KEY(account_id,kind,${pk}))${layout}`)
    }
    createHomeIndexes(db)
    createHistoryIndex(db)
}
// Left pad canonical decimal IDs to 20 characters so SQLite can seek
// directly to the cursor, including values above signed INT64_MAX.
const historyOrder = "printf('%20s',record_id)"
// No extra index entry for standard draws. Bound the reserved cache space
// without fetching item bodies; unusual or old rows take the complete reader.
const historyLimit = 128
const historyException = `NOT (kind='gacha.history' AND extra IS NULL AND typeof(record_id)='text'
    AND typeof(gacha_time)='text' AND typeof(items)='text'
    AND typeof(pool_id)='integer' AND typeof(gacha_type)='integer'
    AND length(CAST(record_id AS BLOB))+length(CAST(gacha_time AS BLOB))+length(CAST(items AS BLOB))<=${historyLimit}
    AND json_valid(items))`
export function createHistoryIndex(db) {
    db.exec(`CREATE INDEX IF NOT EXISTS gacha_page ON gacha_history(account_id,gacha_type,${historyOrder})`)
    db.exec(`CREATE INDEX IF NOT EXISTS gacha_legacy_128 ON gacha_history(account_id) WHERE ${historyException}`)
}
export function historyReader(db) {
    const spec = layouts.get('gacha.history')
    const columns = 'record_id,pool_id,gacha_type,gacha_time,items,extra'
    const sql = 'SELECT ' + columns + ' FROM gacha_history WHERE account_id=?'
    const scan = db.prepare(sql).raw()
    const page = db.prepare(sql + ` AND gacha_type=? AND ${historyOrder}<? ORDER BY ${historyOrder} DESC LIMIT ?`).raw()
    // Both arms seek the same index. Merge by uint64 order before applying
    // the limit, including when current and legacy draws interleave.
    const seek = `SELECT ${columns},${historyOrder} AS sort_id FROM gacha_history WHERE account_id=? AND ${historyOrder}<?`
    const mixed = db
        .prepare(
            `${seek} AND gacha_type=?
        UNION ALL ${seek} AND gacha_type IS NULL AND
        COALESCE(json_extract(extra,'$.gacha_type')=?, COALESCE(pool_id,json_extract(extra,'$.pool_id')) IN (SELECT value FROM json_each(?)))
        ORDER BY sort_id DESC LIMIT ?`,
        )
        .raw()
    const header = db.prepare(
        `SELECT json_extract(state,'$.__collections."gacha.history"') AS n FROM players WHERE account_id=?`,
    )
    const restore = ([key, ...data]) => decode(spec, key, data)
    const checked = new WeakMap()
    return (id, token, catalog, type, cursor, limit, validate) => {
        let meta = checked.get(token)
        if (!meta || meta.catalog !== catalog) {
            const expected = header.get(id)
            if (!expected) throw Error('Player not found')
            const counts = new Map()
            const legacy = new Map()
            let count = 0
            for (const raw of scan.iterate(id)) {
                const row = restore(raw)
                const { type: category } = validate(catalog, row)
                keyOf(spec, row)
                if (raw[2] === null) {
                    if (!legacy.has(category)) legacy.set(category, new Set())
                    if (row.gacha_type == null) legacy.get(category).add(row.pool_id)
                }
                counts.set(category, (counts.get(category) ?? 0) + 1)
                count++
            }
            if (count !== (expected.n ?? 0)) throw Error('Invalid collection gacha.history')
            for (const [category, pools] of legacy) legacy.set(category, JSON.stringify([...pools]))
            meta = { catalog, counts, legacy }
            checked.set(token, meta)
        }
        const key = String(cursor || 1n << 64n).padStart(20)
        const pools = meta.legacy.get(type)
        return {
            total: meta.counts.get(type) ?? 0,
            rows: (pools
                ? mixed.all(id, key, type, id, key, type, pools, limit + 1)
                : page.all(id, type, key, limit + 1)
            ).map(restore),
        }
    }
}
export function removeCollections(db) {
    for (const table of tables.keys()) db.exec('DROP TABLE ' + table)
}
// Both sides of the delta use the same marker. It never reaches SQLite
// or the worker. Detached rows can only borrow the published frozen value.
const keepJson = Symbol('unchanged JSON column')
// Iteration order is observable for some saved dictionaries. A moved key
// must take the regular encoder even when its associated value is equal.
function sameJson(a, b) {
    if (a === b) return true
    if (
        !a ||
        !b ||
        typeof a !== 'object' ||
        typeof b !== 'object' ||
        Object.getPrototypeOf(a) !== Object.getPrototypeOf(b) ||
        typeof a.toJSON === 'function'
    )
        return false
    if (Array.isArray(a)) return a.length === b.length && b.every((value, i) => sameJson(a[i], value))
    const keys = Object.keys(a),
        prior = Object.keys(b)
    return keys.length === prior.length && keys.every((key, i) => key === prior[i] && sameJson(a[key], b[key]))
}
function encode(spec, value, previous, next) {
    if (!spec.wrap && (!value || typeof value !== 'object' || Array.isArray(value)))
        return [...spec.fields.map(() => null), JSON.stringify(value)]
    const extra = spec.wrap ? { [spec.wrap]: value } : { ...value }
    if (spec.nested && extra[spec.nested]) extra[spec.nested] = { ...extra[spec.nested] }
    if (spec.key) delete extra[spec.key]
    const data = spec.fields.map(({ field, type, parent, derive }, i) => {
        if (derive) return derive(value)
        const owner = parent ? extra[parent] : extra
        const v = owner?.[field]
        if (v === undefined) return null
        if (type === 'json') {
            delete owner[field]
            if (next?.[i] === keepJson) return keepJson
            if (
                previous &&
                !spec.wrap &&
                !parent &&
                v &&
                typeof v === 'object' &&
                Object.isFrozen(previous[field]) &&
                sameJson(v, previous[field])
            )
                return keepJson
            return JSON.stringify(v)
        }
        if (
            type === 'flag'
                ? typeof v !== 'boolean'
                : type === 'text'
                  ? typeof v !== 'string'
                  : !Number.isSafeInteger(v)
        )
            return null
        delete owner[field]
        return type === 'flag' ? Number(v) : v
    })
    data.push(Object.keys(extra).length ? JSON.stringify(extra) : null)
    return data
}
function decode(spec, key, values, positions, previous) {
    const extra = values[positions ? positions[spec.fields.length] : spec.fields.length]
    const row = extra == null ? {} : JSON.parse(extra)
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row
    if (spec.key) row[spec.key] = spec.numeric ? Number(key) : key
    for (let i = 0; i < spec.fields.length; i++) {
        const { field, type, parent, derive } = spec.fields[i]
        if (derive) continue
        const value = values[positions ? positions[i] : i]
        if (value === null) continue
        const owner = parent ? row[parent] : row
        if (Object.hasOwn(owner, field)) throw Error('Duplicate stored field ' + field)
        owner[field] =
            value === keepJson
                ? previous[field]
                : type === 'json'
                  ? JSON.parse(value)
                  : type === 'flag'
                    ? Boolean(value)
                    : value
    }
    return spec.wrap ? row[spec.wrap] : row
}
// A new column takes over a field that existing rows still hold in extra. A
// later save would fill the column and leave the old copy behind, and such a
// row can no longer be read. Move the values when the column is added.
export function recodeRows(db, table, added) {
    const accounts = db.prepare('SELECT account_id FROM players').pluck().all()
    let moved = 0
    for (const [name, spec] of layouts) {
        const dimensions = Object.entries(spec.dimensions ?? {}),
            columns = [...spec.fields.map((f) => f.column), 'extra', ...dimensions.map(([column]) => column)]
        if (spec.table !== table || !columns.some((column) => added.includes(column))) continue
        const read = db.prepare(`SELECT ${spec.pk},${columns} FROM ${table} WHERE account_id=? AND kind=?`).raw(),
            save = db.prepare(
                `UPDATE ${table} SET ${columns.map((c) => c + '=?')} WHERE account_id=? AND kind=? AND ${spec.pk}=?`,
            )
        for (const id of accounts)
            for (const [key, ...stored] of read.all(id, name)) {
                const value = decode(spec, key, stored),
                    next = [...encode(spec, value), ...dimensions.map(([, get]) => get(key))]
                if (next.every((item, i) => item === stored[i])) continue
                if (!isDeepStrictEqual(decode(spec, key, next), value))
                    throw Error(`Layout upgrade changed ${name} ${key} of player ${id}`)
                save.run(...next, id, name, key)
                moved++
            }
    }
    return moved
}
export function collectionWriter(db, update) {
    const queries = new Map()
    return (id, changes) => {
        for (const [name, key, ordinal, values] of changes ?? []) {
            let sql = queries.get(name)
            if (!sql) {
                const spec = layouts.get(name),
                    pk = spec.pk
                const dimensions = Object.entries(spec.dimensions ?? {})
                const cols = [
                    'ordinal',
                    ...spec.fields.map((f) => f.column),
                    'extra',
                    ...dimensions.map(([name]) => name),
                ]
                sql = {
                    dimensions,
                    patch: (diff, id, name, key) =>
                        update(spec.table, cols, diff, `account_id=? AND kind=? AND ${pk}=?`, id, name, key),
                    remove: db.prepare(`DELETE FROM ${spec.table} WHERE account_id=? AND kind=? AND ${pk}=?`),
                    save: db.prepare(`INSERT INTO ${spec.table}(account_id,kind,${pk},${cols}) VALUES(?,?,?,${cols.map(() => '?')})
                    ON CONFLICT(account_id,kind,${pk}) DO UPDATE SET ${cols.map((c) => c + '=excluded.' + c)}`),
                }
                queries.set(name, sql)
            }
            if (ordinal === -1) sql.remove.run(id, name, key)
            else if (ordinal === -2) sql.patch(values, id, name, key)
            else sql.save.run(id, name, key, ordinal, ...values, ...sql.dimensions.map(([, get]) => get(key)))
        }
    }
}
function change(changes, name, spec, key, old, ordinal, value, freeze) {
    const encoded = encode(spec, value, old?.value)
    let chars = rowSize(key, encoded)
    if (!old) {
        changes.push([name, key, ordinal, encoded])
    } else {
        const prior = encode(spec, old.value, undefined, encoded)
        const delta = coreDelta([old.ordinal, ...prior], [ordinal, ...encoded])
        if (!delta.length) return old
        changes.push([name, key, -2, delta])
        if (encoded.includes(keepJson)) chars += old.chars - rowSize(key, prior)
    }
    return { ordinal, chars, value: freeze(decode(spec, key, encoded, undefined, old?.value)) }
}

// Row commands use the same schema/codec as legacy saves. Membership, joined
// records and reciprocal bindings need their own complete repository contract;
// never discover such a limitation after committing a partially handled write.
const requestBindingFields = new Map([
    [heroList, new Set(['wguid', 'pet_id', 'oguid'])],
    ['ornaments', new Set(['wear_hero'])],
    ['pets', new Set(['hero_id'])],
    ['player.soulessence_infos.soulessences', new Set(['wear_hero'])],
])
export function checkCollectionUpdate(name, key, before, after) {
    const spec = layouts.get(name)
    if (!spec || spec.entries || spec.wrap || ((spec.split || spec.join) && !spec.single))
        throw Error('Collection requires a different request repository: ' + name)
    if (spec.single && key !== 'head') throw Error('Invalid request header identity')
    if (
        (spec.array && (!before || !after)) ||
        (before && keyOf(spec, before, key) !== key) ||
        (after && keyOf(spec, after, key) !== key)
    )
        throw Error('Collection request must preserve an existing identity: ' + name)
    for (const field of requestBindingFields.get(name) ?? [])
        if (
            Object.hasOwn(before ?? {}, field) !== Object.hasOwn(after ?? {}, field) ||
            !Object.is(before?.[field], after?.[field])
        )
            throw Error('Binding write requires the binding repository: ' + name)
}
export function collectionNamesUnder(root) {
    return [...layouts.keys()].filter((name) => name === root || name.startsWith(root + '.'))
}
export function requestHeaderValue(name, value) {
    if (!layouts.get(name)?.single || !value) throw Error('Not a request header collection: ' + name)
    const omitted = new Map()
    for (const child of collectionNamesUnder(name))
        if (child !== name) {
            let node = omitted
            const parts = child.slice(name.length + 1).split('.')
            for (const [i, key] of parts.entries()) {
                if (node.has(key) && node.get(key) === null) break
                if (!node.has(key)) node.set(key, new Map())
                if (i === parts.length - 1) node.set(key, null)
                else if (node.get(key)) node = node.get(key)
            }
        }
    function copy(source, except) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) return source
        const result = {}
        for (const key of Object.keys(source)) {
            if (except.get(key) === null) continue
            const item = readDraftField(source, key)
            Object.defineProperty(result, key, {
                value: except.has(key) ? copy(item, except.get(key)) : item,
                writable: true,
                configurable: true,
                enumerable: true,
            })
        }
        return result
    }
    return copy(value, omitted)
}
// Read only the requested DTO from the latest private/pending generation.
// No SQL projection or historical row index is constructed for this read.
export function requestStateRow(state, name, key) {
    const spec = layouts.get(name)
    if (!spec) throw Error('Unknown request collection: ' + name)
    let value = spec.path.reduce((parent, field) => readDraftField(parent, field), state)
    if (value == null) return
    if (spec.single) return key === 'head' ? requestHeaderValue(name, value) : undefined
    if (spec.split) value = spec.split(value)
    return spec.array ? value.find((row, index) => String(keyOf(spec, row, String(index))) === key) : value[key]
}
export function requestWritePaths(rows) {
    const paths = new Set()
    for (const row of rows) {
        if (row.source === '@state') paths.add(row.key)
        else if (layouts.get(row.source)?.single && row.operation === 'update' && row.fields.length)
            for (const field of row.fields) paths.add(row.source + '.' + field)
        else paths.add(row.source)
    }
    return [...paths]
}
// Runtime readers use the same immutable roster contract as restored rows.
// Copy only mutable views: a failed command must not freeze its old baseline.
export function readonlyRequestRosters(state, freeze) {
    const owned = new Set()
    let result = state
    for (const name of [heroList, 'player.group_mgrs', 'tasks']) {
        const path = layouts.get(name).path,
            list = path.reduce((parent, key) => parent?.[key], result)
        if (!Array.isArray(list) || Object.isFrozen(list)) continue
        if (result === state) result = Object.assign(Object.create(Object.getPrototypeOf(state)), state)
        const value = freeze(structuredClone(list)),
            parent = detach(result, path, owned)
        parent[path.at(-1)] = value
        if (name === 'tasks') publishRows(value)
        if (name === heroList) indexRoster({ value, rows: new Map(value.map((row) => [row.guid, { value: row }])) })
    }
    return result
}
// Only changed rows are encoded. Publication is deliberately left to the
// repository, which must preserve old immutable views and revision ownership.
export function encodeCollectionUpdates(previous, edits, freeze) {
    const changes = [],
        rows = new Map(),
        ordinals = new Map()
    let chars = 0
    for (const { source: name, key, before, after } of edits) {
        checkCollectionUpdate(name, key, before, after)
        const old = previous.get(name)?.rows.get(key)
        if (old?.value !== before) throw Error('Stale request collection row: ' + name)
        let updates = rows.get(name)
        if (!updates) rows.set(name, (updates = new Map()))
        if (updates.has(key)) throw Error('Duplicate request collection update')
        let row
        if (after === undefined) changes.push([name, key, -1])
        else {
            let ordinal = old?.ordinal
            if (ordinal === undefined) {
                ordinal = ordinals.get(name) ?? previous.get(name)?.nextOrdinal ?? previous.get(name)?.rows.size ?? 0
                ordinals.set(name, ordinal + 1)
            }
            row = change(changes, name, layouts.get(name), key, old, ordinal, after, freeze)
        }
        updates.set(key, row)
        chars += (row?.chars ?? 0) - (old?.chars ?? 0)
    }
    return { changes, rows, chars, ordinals }
}
export function prepareCollectionUpdates(previous, edits, freeze) {
    if (!edits.length) return { groups: previous, changes: [], chars: 0, sizes: new Map() }
    const encoded = encodeCollectionUpdates(previous, edits, freeze),
        groups = new Map(previous),
        sizes = new Map()
    for (const [name, updates] of encoded.rows) {
        const old = previous.get(name) ?? empty(layouts.get(name)),
            spec = layouts.get(name),
            rows = new Map(old.rows)
        let chars = old.chars
        for (const [key, row] of updates) {
            chars += (row?.chars ?? 0) - (rows.get(key)?.chars ?? 0)
            if (row) rows.set(key, row)
            else rows.delete(key)
        }
        // Copy only this collection's pointer container. Older immutable views
        // and indexes stay valid; unrelated bags/rosters are never traversed.
        let value
        if (spec.array) value = old.value.map((row) => updates.get(keyOf(spec, row))?.value ?? row)
        else {
            value = { ...old.value }
            for (const [key, row] of updates) {
                if (row) Object.defineProperty(value, key, { value: row.value, enumerable: true })
                else delete value[key]
            }
        }
        if (!previous.has(name) || rows.size !== old.rows.size) sizes.set(name, rows.size)
        groups.set(name, {
            value: sealCollection(value),
            rows,
            chars,
            count: rows.size,
            nextOrdinal: encoded.ordinals.get(name) ?? old.nextOrdinal,
            stackMax: old.stackMax,
        })
    }
    return { groups, changes: encoded.changes, chars: encoded.chars, sizes }
}

function empty(spec) {
    return {
        value: spec.array ? [] : Object.create(null),
        rows: new Map(),
        chars: 0,
        stackMax: spec.table === 'items' ? 0n : undefined,
    }
}
// The row index checks uniqueness. Only canonical positive IDs with complete
// types can bypass legacy repair. One unknown row invalidates the proof.
function stackMaximumAfter(max, item) {
    const id = item?.guid
    if (item?.itemtype == null || typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id)) return
    const n = BigInt(id)
    if (n <= 0xffffffffffffffffn) return n > max ? n : max
}
// Build keyed collections without inherited setters or one hidden class per
// incoming GUID. Restore the ordinary object prototype before publication.
export function sealCollection(value) {
    if (!Array.isArray(value)) Object.setPrototypeOf(value, Object.prototype)
    return Object.freeze(value)
}
function append(group, key, row) {
    if (group.rows.has(key)) throw Error('Duplicate v5 collection key ' + key)
    if (group.stackMax !== undefined) group.stackMax = stackMaximumAfter(group.stackMax, row.value)
    group.rows.set(key, row)
    group.nextOrdinal = row.ordinal + 1
    group.chars += row.chars
    if (Array.isArray(group.value)) group.value.push(row.value)
    else group.value[key] = row.value
}
function rowSize(key, values) {
    return key.length + values.reduce((size, v) => size + (typeof v === 'string' ? v.length : 8), 160)
}

// Batch SQL reads pin a single revision, even if the caller retains an
// unread field past a later commit. Only decode cold collections on demand.
const deferredRoots = new Set([
    'world.points',
    'storyIds',
    'pets',
    'petHandbook',
    'worldObjects',
    'storyWatches',
    'ornaments',
    'taskRecords',
    'activities',
    'petEggs',
])
// SQL groups by the clustered key. Sort only the narrow row references
// whose insertion order differs, and only when a collection is opened.
export function inOrder(rows, ordinal) {
    for (let i = 1; i < rows.length; i++)
        if (rows[i][ordinal] < rows[i - 1][ordinal]) {
            rows.sort((a, b) => a[ordinal] - b[ordinal])
            break
        }
    return rows
}
function storedGroup(name, spec, raw, cols, pk, freeze, eager) {
    const positions = spec.fields.map((f) => cols.indexOf(f.column))
    positions.push(cols.indexOf('extra'))
    const identity = cols.indexOf(pk),
        order = cols.indexOf('ordinal')
    function decodeRows() {
        const group = empty(spec)
        const projected = Object.entries(spec.dimensions ?? {}).map(([col, get]) => [cols.indexOf(col), get])
        for (const row of inOrder(raw, order)) {
            for (const [i, get] of projected)
                if (i < 0 || row[i] !== get(row[identity])) throw Error('Inconsistent stored key for ' + name)
            const key = row[identity]
            let chars = key.length + 160
            for (const i of positions) chars += typeof row[i] === 'string' ? row[i].length : 8
            append(group, key, { ordinal: row[order], chars, value: freeze(decode(spec, key, row, positions)) })
        }
        sealCollection(group.value)
        return group
    }
    if (eager || !deferredRoots.has(name)) return decodeRows()
    let chars = 0
    for (const row of raw) {
        chars += 160 + row.length * 8
        for (const v of row) if (typeof v === 'string') chars += v.length
    }
    const result = {
        count: raw.length,
        chars,
        pending: true,
        get value() {
            return unpack().value
        },
        get rows() {
            return unpack().rows
        },
    }
    function unpack() {
        const group = decodeRows()
        Object.defineProperties(result, { value: { value: group.value }, rows: { value: group.rows } })
        result.pending = false
        result.nextOrdinal = group.nextOrdinal
        if (managedFields.includes(name)) publishRows(group.value)
        if (name === 'pets') indexRoster(result)
        return result
    }
    return result
}
export function collectionReaders(db) {
    const readers = []
    function add(table, pk, sql, list) {
        const stmt = db.prepare(sql).raw()
        const cols = stmt.columns().map((c) => c.name)
        const reader = { table, pk, stmt, cols, kind: cols.indexOf('kind'), list }
        if (
            table === 'gacha_history' &&
            db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='gacha_legacy_128'").get()
        ) {
            // Identity login doesn't consume draw rewards. Validate the compact
            // shape in SQL. Extra fields still require the normal collision checks.
            reader.summary = db.prepare(`SELECT count(*) AS count, count(*)*${184 + historyLimit} AS chars
              FROM gacha_history WHERE account_id=? HAVING NOT EXISTS (
                SELECT 1 FROM gacha_history INDEXED BY gacha_legacy_128 WHERE account_id=? AND ${historyException})`)
            reader.complete = db
                .prepare(
                    `SELECT ordinal,record_id,pool_id,gacha_type,gacha_time,items
                     FROM gacha_history WHERE account_id=? AND (SELECT revision FROM players WHERE account_id=?)=?`,
                )
                .raw()
        }
        readers.push(reader)
    }
    for (const [table, { pk, names }] of tables) {
        const all = `SELECT * FROM ${table} WHERE account_id=?`
        // Avoid materializing a wide, mostly NULL row for each point or
        // watched story. Two primary-key ranges cover the remaining kinds.
        const list = names.find((name) => name === 'world.points' || name === 'storyIds')
        if (!list) add(table, pk, all + ' ORDER BY kind')
        else {
            const column = layouts.get(list).fields[0].column
            const ids = db
                .prepare(
                    `SELECT json_group_array(json_array(${pk},ordinal,${column},extra)) FROM ${table} WHERE account_id=? AND kind='${list}'`,
                )
                .pluck()
            add(table, pk, `${all} AND kind<'${list}' UNION ALL ${all} AND kind>'${list}' ORDER BY kind`, {
                ids,
                name: list,
                cols: [pk, 'ordinal', column, 'extra'],
            })
        }
    }
    return readers
}
function historySummary(summary, complete, id, freeze) {
    const result = summary.get(id, id)
    if (!result?.count) return result
    result.pending = true
    result.load = (revision) => {
        const rows = complete.all(id, id, revision)
        if (rows.length !== result.count) throw Error('Invalid collection gacha.history')
        const opened = empty(layouts.get('gacha.history'))
        inOrder(rows, 0)
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i]
            const value = Object.freeze({
                record_id: r[1],
                pool_id: r[2],
                gacha_type: r[3],
                gacha_time: r[4],
                item: freeze(JSON.parse(r[5])),
            })
            append(opened, r[1], { ordinal: r[0], value, chars: 184 + r[1].length + r[4].length + r[5].length })
        }
        publishRows(Object.freeze(opened.value))
        Object.assign(result, opened, { pending: false, load: undefined })
    }
    return result
}
export function readCollections(readers, id, index, freeze, eager) {
    for (const { table, pk, stmt, cols, kind, list, summary, complete } of readers) {
        if (summary && eager === 'identity') {
            const group = historySummary(summary, complete, id, freeze)
            if (group) {
                if (group.count) {
                    index.collections.set('gacha.history', group)
                    index.chars += group.chars
                }
                continue
            }
        }
        if (list) {
            const raw = JSON.parse(list.ids.get(id))
            if (raw.length) {
                const group = storedGroup(list.name, layouts.get(list.name), raw, list.cols, pk, freeze, eager)
                index.collections.set(list.name, group)
                index.chars += group.chars
            }
        }
        const rows = list ? stmt.all(id, id) : stmt.all(id)
        for (let start = 0; start < rows.length;) {
            const name = rows[start][kind],
                spec = layouts.get(name)
            if (spec?.table !== table) throw Error('Invalid collection kind ' + name)
            let end = start + 1
            while (end < rows.length && rows[end][kind] === name) end++
            const raw = start === 0 && end === rows.length ? rows : rows.slice(start, end)
            const group = storedGroup(name, spec, raw, cols, pk, freeze, eager)
            index.collections.set(name, group)
            index.chars += group.chars
            start = end
        }
    }
}
// Only detach ancestor containers. Empty parents and missing fields have
// distinct meanings on the wire, so the parent shell stays in the header.
function detach(root, path, owned) {
    let copy = root
    for (let i = 0; i < path.length - 1; i++) {
        const k = path[i]
        if (!copy[k] || typeof copy[k] !== 'object' || Array.isArray(copy[k])) throw Error('Missing parent ' + k)
        if (!owned.has(copy[k])) {
            copy[k] = { ...copy[k] }
            owned.add(copy[k])
        }
        copy = copy[k]
    }
    return copy
}
// Only for independently decoded SQL rows. These trees cannot contain
// cycles or shared children. Keep structuredClone for live drafts and
// joined projections where aliases may be significant.
export function copyDecoded(value) {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(copyDecoded)
    const copy = {}
    for (const key of Object.keys(value)) {
        if (key === '__proto__') return structuredClone(value)
        copy[key] = copyDecoded(value[key])
    }
    return copy
}
export function collectionView(name, group, freeze) {
    const spec = layouts.get(name)
    if (!spec || !group) throw Error('Unknown stored collection ' + name)
    return spec.join ? (group.view ??= freeze(spec.join(group.value))) : group.value
}
export function restoreCollections(state, index, borrow, managedRows, freeze, local = false) {
    const owned = new Set()
    const sizes = state.__collections ?? {}
    delete state.__collections
    for (const name of Object.keys(sizes).reverse()) {
        const spec = layouts.get(name),
            group = index.collections.get(name)
        if (!spec) throw Error('Unknown collection ' + name)
        const parent = detach(state, spec.path, owned),
            field = spec.path.at(-1)
        if (Object.hasOwn(parent, field) || (group?.count ?? group?.rows.size ?? 0) !== sizes[name])
            throw Error('Invalid collection ' + name)
        if (group && index.collections.has(heroList) && (name === heroList || name === 'ornaments')) continue
        if (borrow && group?.pending) {
            Object.defineProperty(parent, field, {
                enumerable: true,
                configurable: true,
                get: () => {
                    group.load?.(index.revision)
                    return spec.join ? (group.view ??= freeze(spec.join(group.value))) : group.value
                },
                set(value) {
                    Object.defineProperty(this, field, { value, writable: true, enumerable: true, configurable: true })
                },
            })
            continue
        }
        const value = group?.value ?? Object.freeze(spec.array ? [] : {})
        // A joined view belongs to this exact row group.
        // Only a deeply immutable projection can skip splitting it on save.
        // Local query drafts clone on first editable access. Header children
        // detach above, except draw receipts which hydrate directly into gacha.
        const share = borrow && (!spec.single || (local && spec.split && name !== 'gacha'))
        if (share && group && spec.join) group.view ??= freeze(spec.join(value))
        const restored = group?.view ?? (spec.join ? spec.join(value) : value)
        parent[field] =
            share || (managedRows && managedFields.includes(name))
                ? restored
                : spec.join || progressFields.includes(name)
                  ? structuredClone(restored)
                  : copyDecoded(restored)
        if (borrow && ['sbag_infos', 'soulessence_infos'].includes(spec.path[1])) Object.freeze(parent)
    }
    restoreBindings(state, index.collections, borrow)
    for (const name of index.collections.keys())
        if (!Object.hasOwn(sizes, name)) throw Error('Orphan collection ' + name)
}
// Roots and records whose stored value omits a separately stored child.
export const collectionParents = new Set(
    [...layouts.values()].flatMap(({ path }) => path.slice(1).map((_, i) => path.slice(0, i + 1).join('.'))),
)
// Install the same views restoreCollections() would lend to a local draft.
export function adoptCollections(draft, index, freeze) {
    for (const [name, group] of index.collections) {
        const spec = layouts.get(name)
        if (!spec || group.pending || name === heroList || name === 'ornaments' || collectionParents.has(name)) continue
        if (spec.single && !spec.split) continue
        draft.share(
            spec.path,
            collectionView(name, group, freeze),
            ['sbag_infos', 'soulessence_infos'].includes(spec.path[1]),
        )
    }
    shareBindings(draft, index.collections)
}
const progressFields = ['journey.targets', 'achievements.entries']
const tracked = [...progressFields, ...managedFields, 'worldObjectAoi.agents', 'tasks']
// The combat notice validator has compared every collection except the
// independently updated achievement entries. Preserve identity across its
// detached draft, without sharing mutable shells or reordering string keys.
const reusablePaths = Array.from(layouts, ([name, spec]) =>
    name !== 'achievements.entries' && !spec.single ? spec.path : null,
).filter(Boolean)
export function reuseVerifiedCollections(draft, base) {
    for (const path of reusablePaths) {
        let from = base,
            to = draft
        for (let i = 0; i < path.length - 1; i++) {
            from = from?.[path[i]]
            to = to?.[path[i]]
        }
        if (!from || from === to || !to || Object.isFrozen(to)) continue
        const key = path.at(-1),
            before = from[key],
            after = to[key]
        if (!before || before === after || !Object.isFrozen(before)) continue
        if (!Array.isArray(before) && !isDeepStrictEqual(Object.keys(before), Object.keys(after))) continue
        to[key] = before
    }
}
// The old row index stays untouched during prepare and while the worker owns
// the batch. A successful publish transfers its ownership to the new revision.
export function publishCollections(groups) {
    if (!groups.get('pets')?.pending) indexRoster(groups.get('pets'))
    for (const name of tracked) {
        const group = groups.get(name)
        if (!group || group.pending) continue
        if (group.patch) {
            for (const [key, row] of group.patch) {
                if (row) group.rows.set(key, row)
                else group.rows.delete(key)
            }
            delete group.patch
        }
        publishRows(group.value, group.stackMax)
    }
}
function sparseGroup(name, spec, old, input, keys, changes, freeze) {
    const patch = new Map()
    let stackMax = old.stackMax
    const world = name === 'worldObjects'
    const moved = world ? reinsertedWorldKeys(input) : undefined
    let chars = old.chars,
        count = old.rows.size,
        nextOrdinal = old.nextOrdinal ?? count
    for (const position of keys) {
        if (world && !Object.hasOwn(input, position)) {
            const prior = old.rows.get(position)
            if (prior) {
                patch.set(position, null)
                chars -= prior.chars
                count--
                changes.push([name, position, -1])
            }
            continue
        }
        const value = input[position],
            key = keyOf(spec, value, position),
            before = old.rows.get(key)
        if (spec.array && spec.key && (position >= old.value.length ? before : old.value[position]?.[spec.key] !== key))
            throw Error('Invalid appended or replaced ' + name + ' identity')
        if (patch.has(key)) throw Error('Duplicate v5 collection key ' + key)
        const appendAgain = moved?.has(key)
        if (!appendAgain && before && equalData(before.value, value)) continue
        if (!before) count++
        const ordinal = before && !appendAgain ? before.ordinal : nextOrdinal++
        const row = change(changes, name, spec, key, before, ordinal, value, freeze)
        if (stackMax !== undefined) stackMax = stackMaximumAfter(stackMax, row.value)
        patch.set(key, row)
        chars += row.chars - (before?.chars ?? 0)
    }
    if (name === 'pets') {
        if (!patch.size) return old
        // Retained roster arrays have their own GUID index. Never patch
        // the previous map or publish mutable rows from the handler.
        const value = old.value.slice(),
            rows = new Map(old.rows)
        for (const i of keys) {
            const key = input[i].guid,
                row = patch.get(key)
            if (row) {
                value[i] = row.value
                rows.set(key, row)
            }
        }
        return { value: sealCollection(value), rows, chars, count, nextOrdinal }
    }
    if (world) {
        if (!patch.size) return old
        const value = Object.assign(Object.create(null), old.value)
        for (const [key, row] of patch) {
            if (!row || moved?.has(key)) delete value[key]
            if (row) value[key] = row.value
        }
        input = sealCollection(value)
    }
    if (name === 'tasks') {
        if (!patch.size) return old
        input = sealCollection(input.map((row, i) => patch.get(keyOf(spec, row, i))?.value ?? row))
    }
    return { value: input, rows: old.rows, patch, chars, count, nextOrdinal, stackMax }
}
// A detached read can be equal without retaining the published identity.
// Dictionary order is significant for SQL ordinals; nested row equality keeps
// the existing comparator semantics. No draft reference enters the old index.
export function sameCollection(input, previous) {
    if (input === previous) return true
    if (!input || !previous || !Object.isFrozen(previous)) return false
    if (!Array.isArray(input)) {
        const keys = Object.keys(input),
            before = Object.keys(previous)
        if (keys.length !== before.length || keys.some((key, i) => key !== before[i])) return false
    }
    return equalData(input, previous)
}
// `carry` knows what the request left untouched. A kept root reuses its groups
// and what remained of it once they were taken out; any other lent collection
// only skips the comparison with the group it was last found equal to.
export function packCollections(state, previous, freeze, collect, plan, carry) {
    const owned = new Set()
    const changes = [],
        groups = new Map(),
        sizes = {}
    // This detached dictionary is consumed by the persistence projection.
    const rest = Object.assign(Object.create(null), state)
    if (carry)
        for (const [root, { shell }] of carry.kept)
            if (shell === undefined) delete rest[root]
            else rest[root] = shell
    const bindings = compactBindings(state, previous)
    if (rest.gacha?.draw_receipts) {
        if (Array.isArray(rest.gacha.draw_receipts) || typeof rest.gacha.draw_receipts !== 'object')
            throw Error('Invalid gacha receipt map')
        collect('gacha.draw', rest.gacha.draw_receipts)
        rest.gacha = { ...rest.gacha, draw_receipts: {} }
    }
    let chars = 0
    for (const [name, spec] of plan) {
        const old = previous.get(name),
            same = carry?.kept.get(spec.path[0])
        if (same) {
            const group = same.collections.get(name)
            if (group) {
                sizes[name] = group.count ?? group.rows.size
                groups.set(name, group)
                chars += group.chars
            } else if (old) for (const key of old.rows.keys()) changes.push([name, key, -1])
            continue
        }
        const input =
            bindings && name === heroList
                ? bindings.heroes
                : bindings && name === 'ornaments'
                  ? bindings.ornaments
                  : spec.path.reduce((x, k) => x?.[k], rest)
        if (input === undefined || (input === null && name !== rankKind)) {
            if (old) for (const key of old.rows.keys()) changes.push([name, key, -1])
            continue
        }
        if (
            name !== rankKind &&
            !(spec.single && spec.wrap) &&
            (!input || typeof input !== 'object' || Array.isArray(input) !== Boolean(spec.array))
        )
            throw Error('Invalid ' + name)
        delete detach(rest, spec.path, owned)[spec.path.at(-1)]
        const lent = carry && !(bindings && (name === heroList || name === 'ornaments')) && carry.lent(spec.path)
        let group = old
        if (lent && old && carry.storedAs(input) === old) {
            sizes[name] = old.count ?? old.rows.size
            groups.set(name, old)
            chars += old.chars
            continue
        }
        const dirty =
            old &&
            old.value !== input &&
            tracked.includes(name) &&
            (name === 'worldObjects'
                ? worldDelta(old.value, input)
                : name === 'pets'
                  ? petDelta(old.value, input)
                  : changedRows(old.value, input))
        const taskOrder =
            !dirty ||
            name !== 'tasks' ||
            (Array.isArray(input) &&
                input.length >= old.value.length &&
                Object.keys(input).length === input.length &&
                !Object.getOwnPropertySymbols(input).length &&
                input.every((row, i) =>
                    i < old.value.length ? row?.task_id === old.value[i]?.task_id : !old.rows.has(String(row?.task_id)),
                ))
        if (
            dirty &&
            taskOrder &&
            (name === 'worldObjects' || Array.from(dirty).every((k) => Object.hasOwn(input, k)))
        ) {
            group = sparseGroup(name, spec, old, input, dirty, changes, freeze)
        } else if (old?.value !== input && old?.view !== input && !sameCollection(input, old?.view ?? old?.value)) {
            group = empty(spec)
            let ordinal = 0
            const entries = spec.entries ? spec.entries(input) : Object.entries(spec.split ? spec.split(input) : input)
            for (const [k, value, first] of entries) {
                if (first) ordinal = 0
                if (value === undefined && !spec.array) continue
                const key = keyOf(spec, value, k)
                let row = old?.rows.get(key)
                if (!row || row.ordinal < ordinal || !equalData(value, row.value)) {
                    row = change(changes, name, spec, key, row, ordinal, value, freeze)
                }
                ordinal = row.ordinal + 1
                append(group, key, row)
            }
            if (old) for (const key of old.rows.keys()) if (!group.rows.has(key)) changes.push([name, key, -1])
            sealCollection(group.value)
        }
        if (lent) carry.stored(input, group)
        sizes[name] = group.count ?? group.rows.size
        groups.set(name, group)
        chars += group.chars
    }
    return { groups, changes, sizes, chars, rest }
}
