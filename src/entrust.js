import { markAchievementSource } from './dirty-rows.js'
import {
    unclaimedChestExpired,
    chestPausedSeconds,
    chestDeadline,
    chestsFor,
    finishChestPause,
} from './stamina-chest-rules.js'
import { repeatDungeon, repeatEventTables, recordRepeatVictory } from './repeat-event.js'
import { combatEntityView, indexCombatGroupMembers } from './combat-enemy-lifecycle.js'
import { clearMapObjects, worldView, editWorld, putWorld } from './world-object-draft.js'
import { activateSceneCombatGroup } from './scene-combat-group-lifecycle.js'
import { currentMapMember } from './current-map-member.js'
import { currentMapMemberAttribute } from './current-map-attributes.js'
import { recordMainEntrustVictory } from './main-entrust-progress.js'
import { recordRepeatClear } from './repeat-event-progress.js'
import { recordActivityRepeatClear } from './activity-repeat-clear.js'
import { recordBattlePassMainEntrustClear, recordBattlePassRepeatClear } from './battle-pass-tasks.js'
import { applyMaterialStoryVisibility, materialStoryPending } from './multiple-material-story.js'
import { ErrorCode } from './error-codes.js'
import { recordActiveDungeonFinish } from './daily-active.js'
import { visibleEnemySlots } from './enemy-group-visibility.js'
import { ensure } from './handlers/common.js'
import { combatState } from './combat-state.js'
import { enemyDefinition } from './enemy-state.js'
import { recordMaterialVictory } from './material-dungeons.js'
import { grantDungeonStars } from './dungeon-star-rewards.js'
import { materialBlueprintStages } from './material-blueprint-stages.js'
import { recordWeeklyVictory } from './weekly-dungeons.js'
import { entrustChallengeGoals, disabledFormationHeroCount } from './entrust-challenge-goals.js'
import { requireCrisisChallenge } from './crisis-kind.js'
import { crisisBlueprintPlan } from './crisis-blueprint-stages.js'
import { jiyiExploreRoute } from './jiyi-pavillion-tables.js'
import { crisisOverStarRewardSnapshot, recordCrisisVictory } from './crisis-dungeons.js'
import { campaignEpochMillis, campaignEndMillis, campaignElapsedMillis } from './solo-campaign-time.js'
import { soloTimeFields, commissionSeconds } from './solo-dungeon-history.js'

const catalogs = new WeakMap()
export function getEntrustCatalog(tables) {
    let catalog = catalogs.get(tables)
    if (!catalog) {
        catalog = new EntrustCatalog(tables)
        catalogs.set(tables, catalog)
    }
    return catalog
}

export class EntrustCatalog {
    constructor(tables) {
        this.tables = tables
        this.scenes = new Map()
        this.stageCache = new Map()
    }

    get(id, kind) {
        ensure(Number.isInteger(id) && id > 0, 'Invalid entrust ID')
        if (kind === 'jiyi') return jiyiExploreRoute(this.tables, id)
        if (kind === 'crisis') {
            const crisis = this.tables.find('dungeon_crisiscrusade', id),
                dungeon = crisis && this.tables.find('dungeon', crisis.dungeonId)
            ensure(crisis && dungeon, 'Crisis dungeon configuration unavailable', ErrorCode.DungeonConfNotExist)
            requireCrisisChallenge(crisis)
            const key = `crisis:${id}`
            if (!this.scenes.has(key)) {
                const boxes = chestsFor(this.tables, 4, dungeon.id)
                ensure(boxes.length > 0, 'Crisis chest configuration unavailable', ErrorCode.NoStaminaBoxDropConf)
                ensure(boxes.length === 1, 'Crisis chest configuration is ambiguous', ErrorCode.GameConfig)
                const chest = boxes[0],
                    city = this.tables.find('world_city', chest.worldmapcityid),
                    scene = city && this.tables.find('dungeon_scene', city.id),
                    points =
                        city &&
                        this.tables.get('world_borthpos').filter((row) => row.cityId === city.id && row.mainPoint === 1)
                ensure(
                    city?.type === 12 && scene?.mapId === city.id && points?.length === 1,
                    'Crisis scene mapping unavailable',
                    ErrorCode.InstanceSceneConfNotExist,
                )
                this.scenes.set(key, { city, scene, point: points[0], chest })
            }
            return {
                entrust: crisis,
                dungeon,
                crisis,
                material: null,
                weekly: null,
                repeat: null,
                ...this.scenes.get(key),
            }
        }
        const weekly = kind === 'weekly' ? this.tables.find('dungeon_weekly', id) : null
        ensure(kind !== 'weekly' || weekly, 'Weekly dungeon configuration unavailable', ErrorCode.DungeonConfNotExist)
        const repeat = weekly ? null : repeatDungeon(this.tables, id)
        const source = repeat ? repeatEventTables(this.tables) : this.tables
        const commission = weekly ? null : this.tables.find('dungeon_entrust', id),
            material = commission || weekly ? null : this.tables.find('dungeon_material', id),
            entrust = weekly
                ? { ...weekly, groupId: weekly.dungeongroup }
                : (commission ??
                  (material && { ...material, groupId: material.type, taskUnlock: material.unlock }) ??
                  (repeat && { id, dungeonId: id, groupId: 0, taskUnlock: repeat.dungeon.unlockCondition }))
        ensure(entrust, 'Unknown entrust', ErrorCode.EntrustConfigNone)
        const dungeon = source.find('dungeon', entrust.dungeonId)
        ensure(dungeon, 'Entrust dungeon configuration unavailable', ErrorCode.DungeonConfNotExist)
        const key = `${weekly ? 'weekly' : 'legacy'}:${id}`
        if (!this.scenes.has(key)) {
            // The box filter is the explicit dungeon-to-scene relationship.
            // Numbered [test] city labels do NOT correspond to entrust IDs.
            const boxes = chestsFor(source, material || weekly ? 4 : 1, dungeon.id)
            if (weekly) {
                ensure(boxes.length > 0, 'Weekly chest configuration unavailable', ErrorCode.NoStaminaBoxDropConf)
                ensure(boxes.length === 1, 'Weekly chest configuration is ambiguous', ErrorCode.GameConfig)
            }
            const chest = boxes[0]
            const city = chest && source.find('world_city', chest.worldmapcityid)
            const scene = city && source.find('dungeon_scene', city.id)
            const point =
                city && this.tables.get('world_borthpos').find((row) => row.cityId === city.id && row.mainPoint === 1)
            // The scene table can override the dungeon row's generic victory
            // count (for example, chapter boss scenes have one container).
            ensure(
                city && scene?.mapId === city.id && point,
                'Entrust scene mapping unavailable',
                ErrorCode.InstanceSceneConfNotExist,
            )
            this.scenes.set(key, { city, scene, point, chest })
        }
        return { entrust, dungeon, material: weekly ? null : material, repeat, weekly, ...this.scenes.get(key) }
    }

    victoryObjects(id, kind) {
        if (kind === 'crisis') {
            const { scene, crisis } = this.get(id, kind)
            return crisisBlueprintPlan(this.tables, scene, crisis).victoryObjects
        }
        const { scene, repeat } = this.get(id, kind)
        const source = repeat ? repeatEventTables(this.tables) : this.tables
        const [conditionKind, spawner, , , count, ...extra] = String(scene.victoryCondition).split('#').map(Number)
        ensure(
            conditionKind === 2500 && spawner > 0 && count > 0 && !extra.length,
            'Unsupported entrust victory condition',
            ErrorCode.GameConfig,
        )
        const rows = source.get(`worldmap_${scene.id}`).filter((row) => row.spawnerId === spawner)
        ensure(rows.length === count, 'Entrust victory objects do not match configuration', ErrorCode.GameConfig)
        return rows.map((row) => {
            const group = this.tables.find('world_enemy_group', row.expandId)
            const enemies = String(group?.enemyList ?? '')
                .split('|')
                .filter(Boolean)
            ensure(enemies.length > 0 && enemies.length <= 24, 'Entrust enemy group unavailable', ErrorCode.GameConfig)
            return { objectId: row.id, count: enemies.length }
        })
    }

    stages(id, kind) {
        if (kind === 'crisis') {
            const { scene, crisis } = this.get(id, kind)
            return crisisBlueprintPlan(this.tables, scene, crisis).stages
        }
        const key = `${['weekly', 'jiyi'].includes(kind) ? kind : 'legacy'}:${id}`
        if (!this.stageCache.has(key)) {
            const { scene, repeat, material } = this.get(id, kind)
            const source = repeat ? repeatEventTables(this.tables) : this.tables
            const indexed = source
                .get(`worldmap_${scene.id}`)
                .flatMap((row) => {
                    const token = String(row.expandParams ?? '')
                        .split('|')
                        .find((part) => part.toLowerCase().startsWith('autobattleindex#'))
                    if (!token) return []
                    const index = Number(token.split('#')[1])
                    const type = this.tables.find('world_spawner', row.spawnerId)?.objectType
                    ensure(
                        Number.isInteger(index) && index > 0 && [13, 30, 50].includes(type),
                        'Unsupported entrust stage',
                        ErrorCode.GameConfig,
                    )
                    return [{ index, type, row }]
                })
                .sort((a, b) => a.index - b.index)
            const rows = material ? materialBlueprintStages(this.tables, scene, material, indexed) : indexed
            ensure(
                rows.length >= 3 &&
                    rows[0].type === 13 &&
                    rows.at(-1).type === 30 &&
                    rows.slice(1, -1).every((row) => row.type === 50) &&
                    rows.every((row, index) => index === 0 || row.index > rows[index - 1].index),
                'Invalid entrust stage order',
                ErrorCode.GameConfig,
            )
            this.stageCache.set(key, rows)
        }
        return this.stageCache.get(key)
    }

    chest(id, kind) {
        const { dungeon, material, repeat, weekly, crisis } = this.get(id, kind)
        const source = repeat ? repeatEventTables(this.tables) : this.tables
        const [row] = chestsFor(source, material || weekly || crisis ? 4 : 1, dungeon.id)
        ensure(
            row && row.worldmapid === this.stages(id, kind).at(-1).row.id,
            'Entrust chest configuration unavailable',
            ErrorCode.NoStaminaBoxDropConf,
        )
        return row
    }
}

const positiveInstanceId = (value) => Number.isSafeInteger(value) && value > 0

// Old saves may have records without a counter, or a run allocated from
// undefined/null. Repair the server-only identity without replaying a victory
// or detaching the run's reward/favor receipts.
export function normalizeEntrustInstanceState(state) {
    const entrust = (state.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 })
    ensure(
        entrust && typeof entrust === 'object' && !Array.isArray(entrust),
        'Invalid saved entrust state',
        ErrorCode.GameConfig,
    )
    for (const field of ['records', 'starRewards']) {
        entrust[field] ??= {}
        ensure(
            typeof entrust[field] === 'object' && !Array.isArray(entrust[field]),
            'Invalid saved entrust records',
            ErrorCode.GameConfig,
        )
    }
    const run = entrust.run
    const maxUsed = Math.max(
        0,
        ...[
            run?.instance_id,
            run?.restart_of,
            state.lastDungeonTeamOption?.instance_id,
            state.lastSharedSceneExit?.entry_instance_id,
            state.lastCampaignRestart?.from_instance_id,
            state.lastCampaignRestart?.to_instance_id,
            state.sharedTeamRun?.entry_instance_id,
        ].filter(positiveInstanceId),
    )
    if (!positiveInstanceId(entrust.nextInstanceId) || entrust.nextInstanceId <= maxUsed)
        entrust.nextInstanceId = maxUsed + 1
    ensure(
        positiveInstanceId(entrust.nextInstanceId) && entrust.nextInstanceId < Number.MAX_SAFE_INTEGER,
        'Entrust instance identity exhausted',
        ErrorCode.GameConfig,
    )
    if (run && !positiveInstanceId(run.instance_id)) {
        const previous = run.instance_id,
            next = entrust.nextInstanceId
        const rebind = (holder, key = 'instance_id') =>
            holder && typeof holder === 'object' ? { ...holder, [key]: next } : holder
        run.instance_id = next
        for (const field of ['favor_entry', 'repeat_formation', 'chest_given_up']) run[field] = rebind(run[field])
        run.shared_victory = rebind(run.shared_victory, 'entry_instance_id')
        for (const field of ['dungeon_favor_receipts', 'repeat_favor_receipts']) {
            const receipts = run[field]
            if (receipts && typeof receipts === 'object' && !Array.isArray(receipts))
                run[field] = Object.fromEntries(
                    Object.entries(receipts).map(([key, receipt]) => [key, rebind(receipt)]),
                )
        }
        if (state.lastDungeonTeamOption?.instance_id === previous && state.lastDungeonTeamOption)
            state.lastDungeonTeamOption = rebind(state.lastDungeonTeamOption)
        if (state.lastSharedSceneExit?.entry_instance_id === previous && state.lastSharedSceneExit)
            state.lastSharedSceneExit = rebind(state.lastSharedSceneExit, 'entry_instance_id')
        if (state.sharedTeamRun?.entry_instance_id === previous && state.sharedTeamRun)
            state.sharedTeamRun = rebind(state.sharedTeamRun, 'entry_instance_id')
        if (state.lastCampaignRestart) {
            for (const key of ['from_instance_id', 'to_instance_id'])
                if (state.lastCampaignRestart[key] === previous)
                    state.lastCampaignRestart = { ...state.lastCampaignRestart, [key]: next }
        }
        if (!positiveInstanceId(run.restart_of)) delete run.restart_of
        entrust.nextInstanceId = next + 1
    }
    return entrust
}

export function settleEntrustVictory(
    tables,
    state,
    now,
    {
        activationMs = now * 1000,
        freshMaterialVictory = false,
        freshMainVictory = false,
        freshRepeatVictory = false,
        repeatDay,
        freshActiveDungeonVictory = false,
        sharedVictory = null,
    } = {},
) {
    const run = state.entrust?.run
    if (!run || run.status === 4 || run.battle_complete || !run.end_time || !run.battle_start_time) return false
    const catalog = getEntrustCatalog(tables)
    if (!entrustVictoryComplete(catalog, state, run.entrust_id, sharedVictory)) return false
    const config = catalog.get(run.entrust_id, run.kind)
    const { scene, entrust, dungeon } = config
    // Repeat events evaluate dungeon.challenge in recordRepeatVictory.
    // Do not evaluate an unrelated scene challenge group first.
    const goals = ['repeat', 'jiyi'].includes(run.kind) ? [] : entrustChallengeGoals(tables, run, scene, dungeon)
    const elapsed = goals.length ? campaignElapsedMillis(run) / 1000 : 0
    const fresh = freshMaterialVictory || freshMainVictory || freshRepeatVictory || freshActiveDungeonVictory
    // Current parser retains the condition ID. SquadAlive.OnInit reads index1
    // of that full list:60010#0#1 allows zero disabled heroes,not one.
    if (fresh && goals.some((goal) => String(goal.challengeCondition).startsWith('60010#')))
        run.squad_disabled_count = disabledFormationHeroCount(state)
    if (run.squad_disabled_count !== undefined)
        ensure(
            Number.isSafeInteger(run.squad_disabled_count) && run.squad_disabled_count >= 0,
            'Saved settlement formation snapshot is malformed',
            ErrorCode.GameConfig,
        )
    let mask = 0
    goals.forEach((goal, index) => {
        const [type, a, b] = String(goal.challengeCondition).split('#').map(Number)
        // Unsupported requirements must never award an unearned star.
        const met =
            type === 3006
                ? elapsed <= a
                : type === 60007 && a === 0
                  ? run.hero_deaths !== undefined && run.hero_deaths < b
                  : type === 60010
                    ? run.squad_disabled_count !== undefined && run.squad_disabled_count <= a
                    : false
        if (met) mask |= 1 << index
    })
    run.battle_complete = true
    // A matching wall-clock second does not prove a new victory. Only the
    // actual final-wave HP transition supplies this nonpersistent witness.
    if (freshActiveDungeonVictory) recordActiveDungeonFinish(tables, state, run.dungeon_id, now)
    // Old completed saves never received a claimable box. Give that one
    // recovered box its configured window once, without changing clear time.
    run.chest_ready_time = run.hero_deaths === undefined ? Math.max(run.end_time, now ?? run.end_time) : run.end_time
    run.status = 3
    run.star_mask = mask
    run.star = goals.reduce((count, _, index) => count + ((mask >>> index) & 1), 0)
    if (run.damage_total === undefined) {
        run.damage_total = String(
            Object.values(state.combat.entities).reduce(
                (total, enemy) => total + (enemy.max_hp ? Math.max(0, enemy.max_hp - enemy.hp) : 0),
                0,
            ),
        )
        run.damage_recovered_from_hp = true
    }
    // The pavilion owns this result; the campaign keeps no record of it.
    if (run.kind === 'jiyi') return true
    if (run.kind === 'repeat') {
        const tuple = recordRepeatClear(tables, state, run, config, now, freshRepeatVictory)
        recordRepeatVictory(tables, state, run, { freshRepeatVictory, repeatDay: tuple ? repeatDay : undefined })
        if (tuple) {
            recordBattlePassRepeatClear(tables, state, tuple, now)
            recordActivityRepeatClear(tables, state, tuple, run, now)
        }
        return true
    }
    if (run.kind === 'material') {
        recordMaterialVictory(
            tables,
            state,
            run,
            mask,
            now,
            freshMaterialVictory,
            !sharedVictory && !state.sharedTeamRun,
        )
        return true
    }
    if (run.kind === 'weekly') {
        const previous = state.weeklyDungeonRecords?.[run.entrust_id]?.star ?? 0
        const freshSolo = freshActiveDungeonVictory && !sharedVictory && !state.sharedTeamRun
        recordWeeklyVictory(tables, state, run, mask, freshSolo)
        if (freshSolo) grantDungeonStars(tables, state, run, entrust, mask & ~previous)
        return true
    }
    if (run.kind === 'crisis') {
        recordCrisisVictory(tables, state, run, mask, now, freshActiveDungeonVictory, {
            singlePlayer: !sharedVictory && !state.sharedTeamRun,
        })
        return true
    }
    const old = state.entrust.records[run.entrust_id]
    // Historical star counts alone cannot identify individual unpaid slots.
    const freshSolo = freshMainVictory && !sharedVictory && !state.sharedTeamRun
    if (freshSolo && (!old || old.entrust_start_bit !== undefined))
        grantDungeonStars(tables, state, run, entrust, mask & ~(old?.entrust_start_bit ?? 0))
    const record = {
        ...old,
        ...soloTimeFields(old, run, mask, freshSolo),
        entrust_id: run.entrust_id,
        entrust_star: Math.max(run.star, old?.entrust_star ?? 0),
        success_time: String(old?.success_time ?? run.end_time),
        group_id: entrust.groupId,
        difficulty_id: 0,
        entrust_start_bit: (old?.entrust_start_bit ?? 0) | mask,
        first_reward_claimed: old ? (old.first_reward_claimed ?? true) : false,
    }
    // Keep the previous pending records map immutable when this new source or
    // its outgoing packet fails inside the deferred combat transaction.
    markAchievementSource(state, 'entrust-stars')
    state.entrust = { ...state.entrust, records: { ...state.entrust.records, [run.entrust_id]: record } }
    if (recordMainEntrustVictory(tables, state, run, config, now, freshMainVictory))
        recordBattlePassMainEntrustClear(tables, state, now)
    return true
}

export function entrustChestGivenUp(tables, run) {
    if (run?.chest_given_up === undefined) return false
    const receipt = run.chest_given_up
    ensure(
        receipt &&
            typeof receipt === 'object' &&
            !Array.isArray(receipt) &&
            ['material', 'weekly', 'crisis'].includes(run.kind) &&
            run.battle_complete === true &&
            !run.chest_claimed &&
            Number.isSafeInteger(run.instance_id) &&
            run.instance_id > 0 &&
            receipt.instance_id === run.instance_id &&
            Number.isInteger(receipt.box_id) &&
            receipt.box_id > 0 &&
            receipt.box_id <= 0xffffffff &&
            Number.isSafeInteger(receipt.at) &&
            receipt.at >= 0,
        'Invalid stamina chest give-up receipt',
        ErrorCode.GameConfig,
    )
    ensure(
        receipt.box_id === getEntrustCatalog(tables).chest(run.entrust_id, run.kind).id,
        'Stamina chest give-up identity mismatch',
        ErrorCode.GameConfig,
    )
    return true
}

// LOCAL 3A: the current client adds totalPauseTime to a seconds timestamp.
// Keep partial seconds across multiple pauses. Never reopen an expired box.
export function updateChestPause(c, paused, atMs) {
    const run = c.state.entrust?.run
    if (!run?.battle_complete || c.state.sharedTeamRun || run.chest_claimed || run.chest_given_up) return
    if (run.kind === 'jiyi') return
    if (paused) {
        if (run.chest_pause_at_ms !== undefined) return
        const chest = getEntrustCatalog(c.tables).chest(run.entrust_id, run.kind)
        if (atMs >= chestDeadline(run, chest) * 1000) return
        run.chest_pause_at_ms = Math.max(atMs, (run.chest_ready_time ?? run.end_time) * 1000)
    } else if (run.chest_pause_at_ms !== undefined) {
        finishChestPause(run, atMs)
        c.pushBefore('CSProtoStaminaBoxSync', entrustChestSnapshot(c.tables, c.state, c.now))
    }
}
export function entrustChestSnapshot(tables, state, now) {
    const run = state.entrust?.run
    if (!run?.battle_complete || run.kind === 'jiyi') return { boxes: [] }
    const chest = getEntrustCatalog(tables).chest(run.entrust_id, run.kind)
    const multiple = ['material', 'weekly', 'crisis'].includes(run.kind)
    const claimedAt = run.chest_claimed ? run.chest_claimed_at : undefined
    const closed =
        run.chest_claimed ||
        entrustChestGivenUp(tables, run) ||
        (!state.sharedTeamRun && unclaimedChestExpired(run, chest, now))
    return {
        boxes: [
            {
                box_id: chest.id,
                finish_time: closed ? 0 : (run.chest_ready_time ?? run.end_time),
                ...(!state.sharedTeamRun && (run.chest_paused_ms || run.chest_pause_at_ms)
                    ? { total_pause_time: chestPausedSeconds(run, now) }
                    : {}),
                map_id: state.sharedTeamRun ? run.map_id : 0,
                box_count: run.chest_claimed ? (multiple && !state.sharedTeamRun ? 1 : (run.claim_times ?? 1)) : 0,
                ...(claimedAt === undefined ? {} : { box_count_time: claimedAt, up_time: claimedAt }),
                stage_type: multiple ? 4 : 1,
                stage_id: run.dungeon_id,
            },
        ],
    }
}

export function entrustDamageSnapshot(state, accountId) {
    const run = state.entrust?.run
    return {
        info: [{ player_id: accountId, sum_dmg: run?.damage_total ?? '0', boss_dmg: run?.boss_damage_total ?? '0' }],
    }
}

export function entrustCorpseSnapshot(state, objects) {
    const run = state.entrust?.run
    if (!run || run.map_id !== state.world.map_id || state.sharedTeamRun) return objects
    return objects.map((object) => {
        const corpse = run.corpse_cleanup?.[object.obj_id]
        if (!corpse || !object.expand_data?.battle_group) return object
        // Presentation only: HP remains zero and authoritative live indexes stay empty.
        // Current FillDisplaySlot calls Disappear when the last dying index is removed.
        return {
            ...object,
            expand_data: {
                ...object.expand_data,
                battle_group: { ...object.expand_data.battle_group, world_indexes: corpse.indexes },
            },
        }
    })
}

export function entrustInfoSnapshot(state) {
    return {
        data: Object.values(state.entrust?.records ?? {}).map(
            ({ first_reward_claimed, pending_chest, bestSoloTime, capturedSeconds, ...wire }) => wire,
        ),
    }
}

function firstEntrustRewardClaimed(state, id) {
    const record = state.entrust?.records?.[id]
    if (!record) return false
    ensure(
        record.first_reward_claimed === undefined || typeof record.first_reward_claimed === 'boolean',
        'Invalid first commission reward record',
        ErrorCode.GameConfig,
    )
    // An old clear without a claim flag cannot prove an unused entitlement.
    return record.first_reward_claimed ?? true
}

export function firstEntrustChestFree(state, run, chest) {
    return (
        (run.kind ?? 'entrust') === 'entrust' &&
        [1, 2].includes(chest.firstclear) &&
        !firstEntrustRewardClaimed(state, run.entrust_id)
    )
}

const firstRewardCatalogs = new WeakMap()
export function autoBattleInstance(dungeonId) {
    return { ins_id: dungeonId, ins_star: 7, auto_afk_unlocked: true }
}

export function entrustInstanceSnapshot(tables, state, onlyId, camp) {
    let rows = firstRewardCatalogs.get(tables)
    if (!rows) {
        const freeDungeons = new Set(
            tables
                .get('stamina_chest_drop')
                .filter((row) => [1, 2].includes(row.firstclear) && String(row.worldFilter).split('|')[0] === '1')
                .map((row) => Number(String(row.worldFilter).split('|')[1])),
        )
        rows = tables.get('dungeon_entrust').filter((row) => freeDungeons.has(row.dungeonId))
        firstRewardCatalogs.set(tables, rows)
    }
    const infos = []
    for (const row of rows) {
        if (onlyId !== undefined && row.id !== onlyId) continue
        const record = state.entrust?.records?.[row.id]
        // 0601f0af distinguishes a missing instance from a zero-star clear.
        // 0601f0e0 already treats an absent first-clear receipt as free.
        if (!record) continue
        const data = record.entrust_star === 3 ? autoBattleInstance(row.dungeonId) : { ins_id: row.dungeonId }
        // GetMainEntrustStarCompleteList decodes the three earned bits of
        // 9001. The best single clear separately controls automatic battle.
        const earned = record.entrust_start_bit
        if (data.ins_star === undefined && Number.isInteger(earned) && earned > 0 && earned <= 7) data.ins_star = earned
        const seconds = commissionSeconds(record)
        if (seconds !== undefined) data.success_time = seconds
        data.first_reward = firstEntrustRewardClaimed(state, row.id)
        infos.push(data)
    }
    // Login reuses the validated 9512 rows. An opening alone is not a victory.
    if (camp)
        for (const entry of camp)
            if (entry.status === 4 && entry.star === 7) infos.push(autoBattleInstance(entry.dungeon_id))
    return { infos }
}

export function entrustStarRewardSnapshot(state) {
    return { data: Object.values(state.entrust?.starRewards ?? {}) }
}

export function campaignSnapshot(run) {
    return {
        start_time: run.battle_start_time ?? run.start_time,
        real_start_time: run.real_start_time ?? 0,
        status: run.status,
        star: run.star_mask ?? 0,
        total_elapse_time: Math.floor(campaignElapsedMillis(run) / 1000),
        star_values: [],
        win_values: [],
        lose_values: [],
        cur_scene_id: run.map_id,
        end_time: run.end_time ?? 0,
        dungeon_id: run.dungeon_id,
        // CBT3 EntityLevelUtility looks up dungeon[GetDungeonInstanceId()].
        // This wire field is a configuration ID, not our per-run serial.
        // Keep instance_id server-side for cache isolation and fresh retries.
        dungeon_instance_id: run.dungeon_id,
        scene_datas: [
            {
                scene_id: run.map_id,
                scene_status: run.status === 3 ? 1 : 0,
                cur_step: Math.max(0, (run.stage_index ?? 1) - 1),
                objs: run.scene_objects ?? [],
            },
        ],
    }
}

export function entrustMultiSnapshot(run, participants = 1) {
    ensure(
        Number.isInteger(participants) && participants >= 1 && participants <= 3,
        'Dungeon participant count is malformed',
        ErrorCode.GameConfig,
    )
    return {
        dungeon_id: run.dungeon_id,
        ...(run.enable_end_time ? { enable_end_time: run.enable_end_time } : {}),
        dungeon_player_num: participants,
        // 9512/9513 use the material or weekly row ID, not the dungeon ID.
        ...(participants === 1 && (run.kind === 'material' || run.kind === 'weekly')
            ? { stage_id: run.entrust_id }
            : {}),
        // One successful opening per current run; paid share multipliers are
        // not additional openings. Explicit0 clears the previous run's cache.
        reward_claimed_num: run.chest_claimed ? 1 : 0,
        status:
            run.status === 2
                ? run.materialStory?.clock_origin_ms !== undefined ||
                  (!materialStoryPending(run) && run.stage_index > 1)
                    ? 3
                    : 2
                : run.status === 3
                  ? 4
                  : run.status === 4
                    ? 5
                    : run.status === 5
                      ? 6
                      : 1,
        // MultiplePlayingData passes these timestamps to a millisecond timer.
        // Supplying Unix seconds made the UI display roughly 20,704 days.
        start_time: String(campaignEpochMillis(run)),
        ...(run.materialStory?.timeline_ms !== undefined
            ? { timeline_time: String(run.materialStory.timeline_ms) }
            : {}),
        end_time: String(campaignEndMillis(run)),
        dungeon_scene_id: run.map_id,
        map_id: run.map_id,
        line_id: 1,
        star: run.star_mask ?? 0,
        clearance_time: String(campaignElapsedMillis(run)),
    }
}

export function currentEntrustMultiSnapshot(run, snapshot) {
    // Claiming a box does not leave the dungeon. Native status1 switches to
    // Exit; official9513 becomes idle only after the explicit9511 request.
    // Preserve the caller's stage/stars on claim and reconnect, including the
    // explicit idle snapshot produced by a genuine exit.
    return run.chest_claimed ? { ...snapshot, reward_claimed_num: 1 } : snapshot
}

export function entrustMultiBaseSnapshot(tables, state, accountId, options = {}) {
    if (state.sharedTeamRun) {
        ensure(options.sharedRuns, 'Shared dungeon snapshot authority unavailable', ErrorCode.GameConfig)
        return options.sharedRuns.baseInfo(
            { tables, state, id: accountId, combatSessionId: options.combatSessionId },
            { states: options.states },
        )
    }
    return {
        dungeon_id: state.entrust.run.dungeon_id,
        dungeon_scene_id: state.entrust.run.map_id,
        player_list: [currentMapMember(state, accountId)],
        player_attr_list: [currentMapMemberAttribute(tables, state, accountId)],
        team_option_list: [{ player_id: accountId, stay: true }],
        player_status_list: [{ player_id: accountId, status: 1 }],
    }
}

export function ensureEntrustSceneObjects(
    tables,
    state,
    now,
    {
        activationMs = now * 1000,
        freshMaterialVictory = false,
        freshMainVictory = false,
        freshRepeatVictory = false,
        repeatDay,
        freshActiveDungeonVictory = false,
    } = {},
) {
    const run = state.entrust?.run
    if (!run || state.world.map_id !== run.map_id) return false
    normalizeEntrustInstanceState(state)
    if (state.sharedTeamRun) return refreshSharedEntrustChest(tables, state)
    const config = getEntrustCatalog(tables).get(run.entrust_id, run.kind)
    if (run.map_id !== config.scene.id) {
        run.migrated_from_map = run.map_id
        run.map_id = config.scene.id
        Object.assign(state.world, tables.position(config.point))
        delete state.combat
        delete run.scene_objects
        // Preserve the completed wave index and victory/claim receipt. The
        // correct map has different group IDs; completed groups stay dead.
        if (run.battle_complete && !run.chest_claimed && !entrustChestGivenUp(tables, run))
            run.chest_ready_time = now ?? run.chest_ready_time
    }
    if (!worldView(state)) state.worldObjects = {}
    let changed = false
    const stages = getEntrustCatalog(tables).stages(run.entrust_id, run.kind)
    if (run.sceneObjectVersion !== 4) {
        clearMapObjects(state, run.map_id)
        if (state.combat?.map_id === run.map_id) delete state.combat
        const alreadyWon =
            run.status === 3 &&
            !!(run.kind === 'material' ? state.materialDungeonRecords : state.entrust.records)?.[run.entrust_id]
                ?.success_time
        run.stage_index = alreadyWon ? stages.at(-1).index + 1 : stages[0].index
        if (!alreadyWon) {
            run.status = 2
            run.star = 0
            delete run.battle_start_time
            delete run.battle_start_ms
            delete run.battle_end_ms
            delete run.campaign_timeout_at_ms
            delete run.campaign_paused_ms
            delete run.campaign_pause_at_ms
            delete run.real_start_time
            delete run.end_time
            delete run.rewards
        }
        run.sceneObjectVersion = 4
        changed = true
    }
    const crisisPlan = config.crisis && crisisBlueprintPlan(tables, config.scene, config.crisis),
        crisisVisibility =
            crisisPlan &&
            (run.stage_index >= stages.at(-1).index
                ? crisisPlan.visibility.complete
                : materialStoryPending(run)
                  ? crisisPlan.visibility.story_pending
                  : crisisPlan.visibility.stages.find((row) => row.index === run.stage_index))
    ensure(!crisisPlan || crisisVisibility, 'Crisis visibility stage is unavailable', ErrorCode.GameConfig)
    const crisisActive = crisisVisibility && new Set(crisisVisibility.active_ids)
    for (const row of tables.get(`worldmap_${run.map_id}`)) {
        const key = `${run.map_id}:${row.id}`
        if (worldView(state)[key]) continue
        const coordinates = String(row.position).split('|').map(Number)
        ensure(
            coordinates.length === 3 && coordinates.every(Number.isFinite),
            'Invalid entrust object position',
            ErrorCode.GameConfig,
        )
        putWorld(state, key, {
            obj_id: row.id,
            active: true,
            complete: !!row.initialCompleteState,
            pos: {
                x: Math.round(coordinates[0] * 100),
                y: Math.round(coordinates[1] * 100),
                z: Math.round(coordinates[2] * 100),
            },
            state_data: { step: 0, complete: !!row.initialCompleteState },
        })
        changed = true
    }
    if (state.combat?.map_id === run.map_id)
        for (const field of ['skills', 'bullets', 'elements', 'entities']) state.combat[field] ??= {}
    const battle = combatState(state, run.start_time)
    const groupMembers = indexCombatGroupMembers(battle)
    const stagesById = new Map(stages.map((stage) => [stage.row.id, stage]))
    const hideChest =
        run.kind === 'jiyi' ||
        entrustChestGivenUp(tables, run) ||
        (run.battle_complete &&
            !run.chest_claimed &&
            unclaimedChestExpired(run, getEntrustCatalog(tables).chest(run.entrust_id, run.kind), now))
    for (const row of tables.get(`worldmap_${run.map_id}`)) {
        const record = editWorld(state, `${run.map_id}:${row.id}`)
        const stage = stagesById.get(row.id)
        if (stage) {
            const finished = stage.index < run.stage_index
            const active =
                (crisisActive
                    ? crisisActive.has(row.id)
                    : stage.index === run.stage_index || (stage.type === 30 && finished)) &&
                !([30, 33].includes(stage.type) && hideChest)
            if (
                record.active !== active ||
                record.complete !== finished ||
                record.state_data?.step !== (finished ? 1 : 0)
            )
                changed = true
            record.active = active
            record.complete = finished
            record.state_data = { ...record.state_data, step: finished ? 1 : 0, complete: finished }
        } else if (crisisActive) {
            const active = crisisActive.has(row.id)
            if (record.active !== active) changed = true
            record.active = active
        }
        if (applyMaterialStoryVisibility(run, row, record)) changed = true
        const spawner = tables.find('world_spawner', row.spawnerId)
        if (spawner?.objectType !== 50 && !(config.crisis && [51, 53].includes(spawner?.objectType))) continue
        // An inactive group with omitted times becomes an expired refresh entry
        // on CBT3 (next_time + 10 > time). Keep its server death/visibility data
        // for this run; a fresh entry rebuilds the run and monsters separately.
        if (record.time !== run.start_time || record.next_time !== 0) changed = true
        record.time = run.start_time
        record.next_time = 0
        // The client initializes every configured enemy-group unit while the
        // scene loads, including inactive later waves. All slots need their
        // level and pack at entry; active controls visibility, not metadata.
        const group = tables.find('world_enemy_group', row.expandId),
            packs = String(group?.enemyList ?? '')
                .split('|')
                .filter(Boolean)
        ensure(packs.length > 0 && packs.length <= 24, 'Entrust enemy group unavailable', ErrorCode.GameConfig)
        activateSceneCombatGroup(state, run, row, packs, {
            kind: 'entrust',
            groupMembers,
            phase: `stage:${stage?.index ?? 'ambient'}`,
            active: record.active,
            activatedAtMs: activationMs,
        })
        const monsters = packs.map((_, slot) => {
            const uid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString()
            const enemy = enemyDefinition(tables, state, uid)
            ensure(enemy, 'Entrust enemy attributes unavailable', ErrorCode.NoEnemyConf)
            const old = combatEntityView(battle, uid)
            if (old) battle.entities[uid] = old
            if (!old) {
                battle.entities[uid] = {
                    uuid: uid,
                    ...enemy,
                    hp: stage && stage.index < run.stage_index ? 0 : enemy.max_hp,
                    sp: 0,
                    alive_state: stage && stage.index < run.stage_index ? 1 : 0,
                    updated_at: run.start_time,
                }
                changed = true
            } else if (old.level !== enemy.level || old.max_hp !== enemy.max_hp) {
                const ratio = old.max_hp > 0 ? old.hp / old.max_hp : 1
                battle.entities[uid] = {
                    ...old,
                    level: enemy.level,
                    max_hp: enemy.max_hp,
                    hp: old.hp === 0 ? 0 : Math.max(1, Math.min(enemy.max_hp, Math.round(enemy.max_hp * ratio))),
                }
                changed = true
            }
            return {
                uid,
                obj_type: 3,
                id: enemy.config_id,
                enemy_pack: enemy.pack_id,
                level: enemy.level,
                hp: battle.entities[uid].hp,
                obj_key: { obj_id: row.id, obj_index: slot, group_id: row.expandId },
                move: { pos: record.pos, move_status: 1, area_id: state.world.area_id },
            }
        })
        // VisibleEnemies is independent of the full attribute roster. Keep
        // dead slots' metadata, but never recreate them as visible monsters.
        // The loop above has already materialized each current slot.
        const world_indexes = visibleEnemySlots(monsters, battle.entities)
        const previousIndexes = record.expand_data?.battle_group?.world_indexes
        if (
            !previousIndexes ||
            previousIndexes.length !== world_indexes.length ||
            previousIndexes.some((slot, index) => slot !== world_indexes[index])
        )
            changed = true
        record.expand_data = {
            ...(record.expand_data ?? {}),
            battle_group: { monsters, world_indexes },
        }
    }
    run.scene_objects = runSceneObjects(state, run)
    if (
        settleEntrustVictory(tables, state, now, {
            freshMaterialVictory,
            freshMainVictory,
            freshRepeatVictory,
            repeatDay,
            freshActiveDungeonVictory,
        })
    )
        changed = true
    return changed
}

function runSceneObjects(state, run) {
    const records = worldView(state),
        prefix = `${run.map_id}:`
    return Object.keys(records)
        .filter((key) => key.startsWith(prefix))
        .map((key) => {
            const { claims, ...object } = records[key]
            return object
        })
}

// A live 9974/9979 changes only the last stage. Migrated maps and pending
// star rewards still require the full scene and settlement builder.
export function loadedSoloChestStage(tables, state) {
    const run = state.entrust?.run
    if (
        state.sharedTeamRun ||
        !run?.battle_complete ||
        run.map_id !== state.world.map_id ||
        !['entrust', 'repeat', 'material', 'weekly', 'crisis'].includes(run.kind ?? 'entrust') ||
        run.sceneObjectVersion !== 4 ||
        run.over_star_rewards?.length ||
        (run.kind === 'crisis' && crisisOverStarRewardSnapshot(state, run))
    )
        return
    const catalog = getEntrustCatalog(tables)
    const route = catalog.get(run.entrust_id, run.kind)
    if (route.scene.id !== run.map_id) return
    const last = catalog.stages(run.entrust_id, run.kind).at(-1)
    // Only a current, fully published single campaign can update just its
    // final object. Leave migrations and unannounced victories to the builder.
    if (
        ['entrust', 'repeat'].includes(run.kind ?? 'entrust') &&
        (route.city.type !== 2 ||
            run.status !== 3 ||
            last?.type !== 30 ||
            run.stage_index !== last.index + (run.chest_claimed ? 1 : 0))
    )
        return
    if (
        worldView(state)?.[`${run.map_id}:${last.row.id}`] &&
        run.scene_objects?.some((obj) => obj.obj_id === last.row.id)
    )
        return last
}

// Static type-4 boxes do not tick on the client. The active flag is the
// one-shot gate, so a closed box never schedules another write.
export function expiredSoloChestStage(tables, state, now) {
    const run = state.entrust?.run
    if (
        !run?.battle_complete ||
        state.sharedTeamRun ||
        run.map_id !== state.world.map_id ||
        run.chest_claimed ||
        run.chest_given_up ||
        run.chest_pause_at_ms !== undefined ||
        !['material', 'weekly', 'crisis'].includes(run.kind)
    )
        return
    const [box] = chestsFor(tables, 4, run.dungeon_id)
    if (!box || !worldView(state)?.[`${run.map_id}:${box.worldmapid}`]?.active || !unclaimedChestExpired(run, box, now))
        return
    const stage = loadedSoloChestStage(tables, state)
    if (stage?.row.id === box.worldmapid) return stage
}

export function refreshSharedEntrustChest(tables, state) {
    const run = state.entrust?.run
    if (!state.sharedTeamRun || !run?.battle_complete || state.world.map_id !== run.map_id) return false
    const last = getEntrustCatalog(tables).stages(run.entrust_id, run.kind).at(-1)
    ensure(last?.type === 30, 'Shared personal chest stage is unavailable', ErrorCode.GameConfig)
    return refreshPersonalChest(tables, state, last)
}

export function refreshPersonalChest(tables, state, last, expired = false) {
    const run = state.entrust.run
    const record = editWorld(state, `${run.map_id}:${last.row.id}`),
        givenUp = entrustChestGivenUp(tables, run),
        finished = !!run.chest_claimed || givenUp
    ensure(record, 'Personal chest object is unavailable', ErrorCode.GameConfig)
    const active = !givenUp && !expired
    const changed = record.active !== active || record.complete !== finished
    record.active = active
    record.complete = finished
    record.state_data = { ...record.state_data, step: finished ? 1 : 0, complete: finished }
    run.stage_index = last.index + (finished ? 1 : 0)
    if (state.sharedTeamRun) run.scene_objects = runSceneObjects(state, run)
    else {
        const { claims, ...chest } = record
        run.scene_objects = run.scene_objects.map((obj) => (obj.obj_id === chest.obj_id ? chest : obj))
    }
    return changed
}

export function entrustVictoryComplete(catalog, state, id, sharedVictory = null) {
    const kind = state.entrust?.run?.entrust_id === id ? state.entrust.run.kind : undefined
    const { scene } = catalog.get(id, kind)
    if (state.world.map_id !== scene.id || state.combat?.map_id !== scene.id) return false
    if (state.sharedTeamRun) {
        const ref = state.sharedTeamRun,
            run = state.entrust.run
        if (
            !sharedVictory ||
            sharedVictory.id !== ref.id ||
            sharedVictory.generation !== ref.generation ||
            sharedVictory.map_id !== scene.id ||
            sharedVictory.phase !== 'complete' ||
            run.instance_id !== ref.entry_instance_id ||
            run.end_time !== sharedVictory.encounter?.combat_end_time ||
            run.battle_start_time !== sharedVictory.encounter?.battle_start_time
        )
            return false
    }
    const enemies = state.sharedTeamRun ? sharedVictory.encounter.entities : state.combat.entities
    return catalog
        .victoryObjects(id, kind)
        .every(({ objectId, count }) =>
            Array.from({ length: count }, (_, slot) =>
                ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(objectId)).toString(),
            ).every((uuid) => enemies[uuid]?.hp === 0),
        )
}
