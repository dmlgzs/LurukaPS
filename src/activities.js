import { ptShopCommonTimes } from './shops.js'
import { massKiboCommonTimes } from './mass-kibo.js'
import {
    compileCurrentFinishCondition,
    evaluateCurrentFinishCondition,
    currentFinishEvaluator,
} from './finish-condition-service.js'
import { ndayRule, readNday } from './nday-conditions.js'
import { finishConditionLeaves, finishConditionHasKind, sameFinishConditionLeaf } from './finish-condition-engine.js'
import loginPolicy from '../configs/login-day-progress-policy.json' with { type: 'json' }
import { KiboTourSystem } from './kibo-tours.js'
import { createHash, randomInt } from 'node:crypto'
import { configTime } from './shops.js'
import { TaskGraphs, nodeConditions, asList, acceptTask, taskUnlocked } from './tasks.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { appShareRewardId } from './activity-app-share.js'
import { doubleDropRules, doubleDropSnapshot } from './activity-double-drop.js'
import { versionPointRules, versionPoints } from './activity-version-points.js'
import { scopedCultRankSnapshot } from './cult-rank-context.js'
import { activityTables } from './activity-tables.js'
import { productionTables } from './production-tables.js'
import { GrowupSystem } from './growup.js'
import { growupArchiveSnapshot } from './growup-archive.js'
import { growupRewardDisplay } from './growup-score.js'
import { publishGrowupCredit } from './growup-finance.js'
import { publishGrowupShop } from './growup-shop.js'
import { growupDayStartPresentation, growupPresentation } from './growup-status-presentation.js'
import { activityAbyssStarValue } from './activity-abyss-star.js'
import { activityRepeatStarValue } from './activity-repeat-star.js'
import { staticTimeRows, shopTimeDefinitions, mergeCommonTime } from './time-definitions.js'
import { mallCommonTimeDefinitions } from './mall-time-policy.js'
import {
    activityWindow,
    activityTableWindow,
    activityCondition,
    activityUnlocked,
    activitySystemUnlocked,
    activityGuideIssues,
} from './activity-access.js'
import { readDraftField, readDraftBranch } from './dirty-rows.js'
import { editStatePath } from './borrowed-state.js'
import { teachingRewardSource } from './activity-teaching.js'
import { conditionCommonTimes } from './condition-time.js'
import { attendanceSnapshot, closeCompletedAttendance } from './activity-version-sign.js'
import { followActivitySnapshot, paidFollowReward } from './activity-follow.js'
import { activityLoginDayValue } from './activity-login-days.js'
import { kiboSurveySnapshot } from './activity-kibo-survey.js'
import { activitySubmissionSnapshot } from './activity-submit-items.js'

function claimedAll(rows, receipts) {
    if (!rows?.length || !Array.isArray(receipts) || receipts.length < rows.length) return false
    const paid = new Set(receipts)
    return rows.every((row) => paid.has(row.id))
}

export class ActivityCatalog {
    constructor(tables, { tourPolicy, cultRankReader, trialRandomInt = randomInt } = {}) {
        this.trialRandomInt = trialRandomInt
        this.cultRankReader = cultRankReader
        this.commonTimeSources = []
        this.external = tables
        this.graphs = new TaskGraphs(tables)
        tables = activityTables(productionTables(tables))
        this.tables = tables
        this.growup = new GrowupSystem(tables)
        this.rows = tables.get('game_events')
        this.tours = new KiboTourSystem(tables, this.rows, tourPolicy)
        this.rewards = tables.get('game_events_reward')
        this.productionRewards = this.rewards.some((row) => finishConditionHasKind(row.finishCondition, 13025))
        this.rewardById = new Map(this.rewards.map((row) => [row.id, row]))
        this.rewardsByGroup = new Map()
        for (const row of this.rewards) {
            if (!this.rewardsByGroup.has(row.groupId)) this.rewardsByGroup.set(row.groupId, [])
            this.rewardsByGroup.get(row.groupId).push(row)
        }
        this.versionPoints = versionPointRules(tables, this.rows, this.rewardsByGroup)
        this.doubleDrops = doubleDropRules(tables, this.rows)
        // LOCAL 15102 is a server removal, not a client progress threshold.
        const close = loginPolicy.rewardCardClose
        this.removableCards = new Set(
            this.rows.filter((row) => sameFinishConditionLeaf(row.eventClosed, [15102, row.id])).map((row) => row.id),
        )
        this.receiptCards = new Map()
        if (close?.afterAllRewards === 'next-main-entry-except-reconnect') {
            for (const row of this.rows) {
                const supported =
                    row.type === 70
                        ? close.sevenDay === 'all-targets-pages-and-totals'
                        : close.ordinaryTypes.includes(row.type)
                if (supported && this.removableCards.has(row.id)) this.receiptCards.set(row.id, row)
            }
        }
        // 13123 belongs to a specific level. No activity scans on ordinary
        // combat reports, unrelated victories or replays below the best score.
        this.abyssRewards = new Map()
        for (const row of this.rows) {
            for (const reward of this.rewardsByGroup.get(row.id) ?? []) {
                for (const [kind, level, stars] of finishConditionLeaves(reward.finishCondition)) {
                    if (kind !== 13123) continue
                    if (!this.abyssRewards.has(level)) this.abyssRewards.set(level, [])
                    this.abyssRewards.get(level).push({ row, stars, id: reward.id })
                }
            }
        }
        this.levelEvents = this.rows.filter((row) =>
            this.rewardsByGroup.get(row.id)?.some((reward) => finishConditionHasKind(reward.finishCondition, 2004)),
        )
        this.levelGates = this.rows.filter(
            (row) =>
                !this.levelEvents.includes(row) &&
                String(activityCondition(row) || '')
                    .split('|')
                    .some((term) => term.startsWith('2004#') || term.startsWith('2554#')),
        )
        this.resetHour = Number(tables.get('game').find((r) => r.title === 'DAILY_REFRESH_TIME')?.value ?? 4)
        this.productionTargets = new Map()
        this.guideIssues = new Map()
        this.guideByTask = new Map()
        this.activitySteps = new Map()
        for (const row of this.rows) {
            const issues = activityGuideIssues(tables, row)
            // Match the 12045 clauses used by activityConditionUnlocked.
            // Most batched task acknowledgements cannot change this directory.
            for (const term of String(activityCondition(row) || '').split('|')) {
                const [kind, task, node] = term.split('#').map(Number)
                if (kind !== 12045 || issues.length) continue
                if (!this.activitySteps.has(task)) this.activitySteps.set(task, new Set())
                this.activitySteps.get(task).add(node)
            }
            if (row.guideTaskId && !issues.length) {
                const id = row.guideTaskId
                // Never attach an unrelated calendar when a guide is shared.
                this.guideByTask.set(id, this.guideByTask.has(id) ? null : row)
            }
            if (issues.length) {
                this.guideIssues.set(row.id, issues)
                console.warn(
                    '[activities]',
                    JSON.stringify({ event: 'unavailable-guide-config', activity: row.id, issues }),
                )
            }
        }
    }
    day(now) {
        return Math.floor((now + (8 - this.resetHour) * 3600) / 86400)
    }
    nextDayAt(now) {
        return (this.day(now) + 1) * 86400 - (8 - this.resetHour) * 3600
    }
    window(row, now) {
        return activityWindow(this.tables, row, now)
    }
    // Without the panel's opening settings.
    tableWindow(row, now) {
        return activityTableWindow(this.tables, row, now)
    }
    unlocked(row, state, systemGate) {
        return activityUnlocked(row, state, this.tables, systemGate)
    }
    taskDone(state, id) {
        return (readDraftField(state, 'taskRecords') ?? []).some((r) => r.task_id === id && r.count > 0)
    }
    // Which guides are open; the only thing below that changes with time alone.
    guidePeriod(now) {
        return this.rows
            .filter((row) => row.guideTaskId)
            .map((row) => {
                const w = this.window(row, now)
                return Number(now >= w.start_time && now <= w.end_time)
            })
            .join('')
    }
    ensureGuideTasks(state, now) {
        const added = []
        for (const row of this.rows) {
            if (
                !row.guideTaskId ||
                this.guideIssues.has(row.id) ||
                !this.active(row, state, now) ||
                this.taskDone(state, row.guideTaskId) ||
                (readDraftField(state, 'tasks') ?? []).some((t) => t.task_id === row.guideTaskId)
            )
                continue
            const graph = this.graphs.get(row.guideTaskId)
            if (!taskUnlocked(graph, state)) continue
            acceptTask(graph, state, now)
            added.push(row.guideTaskId)
        }
        return added
    }
    guideReturnPoint(state, now, dungeonId) {
        for (const row of this.rows) {
            if (!row.guideTaskId || this.guideIssues.has(row.id) || !this.active(row, state, now)) continue
            const task = state.tasks?.find((x) => x.task_id === row.guideTaskId)
            if (!task || this.taskDone(state, row.guideTaskId)) continue
            const graph = this.graphs.get(row.guideTaskId)
            for (const current of task.nodes) {
                const node = graph.nodes.get(current.node_id)
                const cleared = asList(node.prevNodeIdList).some(
                    (id) =>
                        task.finish_nodes.includes(id) &&
                        nodeConditions(graph.nodes.get(id)).some((condition) => {
                            const required = condition.__type_TaskConditionBaseData?.__type_TaskCondDungeonData
                            const receipt = state.storyCampaignClears?.[required?.dungeonId]
                            return (
                                (required?.isOver === true || required?.isOver === 1) &&
                                (!dungeonId || required.dungeonId === dungeonId) &&
                                receipt?.count >= Math.max(1, required.count ?? 1) &&
                                receipt.task_proof
                            )
                        }),
                )
                if (!cleared) continue
                for (const condition of nodeConditions(node)) {
                    const base = condition.__type_TaskConditionBaseData
                    const target = base?.__type_TaskCondInSceneData?.sceneId
                    const point = this.external.find('world_borthpos', base?.mapData?.birthId)
                    if (
                        condition.conditionId === 2519 &&
                        point?.cityId === target &&
                        target === base.mapData.sceneId &&
                        target !== state.world.map_id
                    )
                        return point
                }
            }
        }
        return null
    }
    // A captured server deletion is not a locally inferred claim receipt.
    // Never initialize the card again as a new sign-in or permit a new claim.
    removedByCapture(state, id) {
        return this.removableCards.has(id) && readDraftField(state, 'activities')?.[id]?.removedByCapture === true
    }
    active(row, state, now, systemGate) {
        if (this.removedByCapture(state, row.id)) return false
        const w = this.window(row, now)
        return now >= w.start_time && now <= w.end_time && this.unlocked(row, state, systemGate)
    }
    entry(state, id) {
        return ((state.activities ??= {})[id] ??= {
            opened: 0,
            claims: [],
            sign: { count: 0, time: 0, reward_count: 0 },
        })
    }
    rankFacts(c, ids = []) {
        if (!this.cultRankReader || !Number.isSafeInteger(c?.id) || c.id < 1) return new Map()
        let cache = c.cultRankReadCache
        if (
            !cache ||
            cache.state !== c.state ||
            cache.id !== c.id ||
            cache.now !== c.now ||
            cache.revision !== (c.state.cultRankRevision ?? 0)
        ) {
            cache = { state: c.state, id: c.id, now: c.now, revision: c.state.cultRankRevision ?? 0, facts: new Map() }
            c.cultRankReadCache = cache
        }
        for (const id of ids)
            if (!cache.facts.has(id))
                cache.facts.set(id, scopedCultRankSnapshot(this.cultRankReader, c.state, c.id, id, c.now))
        return cache.facts
    }
    resolveFinishLeaf(tokens, activityId) {
        const kind = tokens[0]
        if (kind === 81701) {
            const rule = this.versionPoints.get(activityId)
            return rule &&
                tokens.length === 4 &&
                tokens[1] === activityId &&
                tokens[2] === rule.threshold &&
                tokens[3] > 0 &&
                tokens[3] <= rule.limit
                ? { sourceKey: 'event-leaf', target: tokens[3] }
                : null
        }
        const shapes = { 16083: 3, 13123: 3, 81002: 3, 61014: 3, 80004: 3, 80006: 3, 13044: 3, 13025: 4 }
        if (tokens.length !== shapes[kind]) return null
        if (!tokens.slice(1).every((n) => Number.isSafeInteger(n) && n >= 0)) return null
        const target = [13123, 61014, 80004].includes(kind) ? 1 : tokens.at(-1)
        return target > 0 ? { sourceKey: 'event-leaf', target } : null
    }
    finishConditionResult(text, state, activityId, rankFacts, now, strict = false, target, facts) {
        const program = compileCurrentFinishCondition(this.external, text, {
            scope: 'event-reward',
            activityId,
            target,
            resolveScoped: (tokens) => this.resolveFinishLeaf(tokens, activityId),
        })
        const value = evaluateCurrentFinishCondition(program, {
            tables: this.external,
            state,
            now,
            activityId,
            rankFacts,
            facts,
            readScoped: (_, leaf) => this.readFinishLeaf(leaf.tokens, state, activityId, rankFacts, now, strict),
        })
        const tokens = program.ast?.type === 'leaf' ? program.ast.tokens : null
        let wireValue = value.rawValue
        if (tokens?.[0] === 80008 && value.complete !== null) wireValue = value.complete ? tokens[2] : 0
        // The 350 rows use para=1 for completion. 10400 carries actual
        // window login days, capped at the individual reward's threshold.
        if (tokens?.[0] === 16083 && value.complete !== null) wireValue = Math.min(tokens[2], value.rawValue)
        return { ...value, wireValue, program }
    }
    condition(text, state, activityId, rankFacts, now, strict = false, target) {
        return this.finishConditionResult(text, state, activityId, rankFacts, now, strict, target).wireValue
    }
    conditionRewardRows(tokens, activityId) {
        if (!this.finishRewardIndex) {
            this.finishRewardIndex = new Map()
            for (const reward of this.rewards)
                for (const leaf of finishConditionLeaves(reward.finishCondition)) {
                    const key = leaf.join('#')
                    if (!this.finishRewardIndex.has(key)) this.finishRewardIndex.set(key, [])
                    this.finishRewardIndex.get(key).push(reward)
                }
        }
        return (this.finishRewardIndex.get(tokens.join('#')) ?? []).filter((row) => row.groupId === activityId)
    }
    readFinishLeaf(tokens, state, activityId, rankFacts, now, strict = false) {
        const [kind, a, b] = tokens
        if (kind === 81701) return versionPoints(state, this.versionPoints.get(activityId))
        if (kind === 16083) return activityLoginDayValue(this, state, tokens, activityId, now, strict)
        if (kind === 13123) return activityAbyssStarValue(this.external, state, tokens)
        if (kind === 81002) return activityRepeatStarValue(this.external, state, tokens, activityId)
        if ([80004, 80006].includes(kind)) {
            const row = this.rows.find((x) => x.type === 60 && x.systemId === a)
            const ends = (row && state.activities?.[row.id]?.growup?.end_data?.complete_end) || []
            if (kind === 80004) return Number(ends.some((x) => x.id === b))
            return Math.max(0, ...ends.map((x) => Number(x.top_rating ?? 0)))
        }
        if (kind === 61014) return Number(!!teachingRewardSource(this.external, state, a, b, activityId))
        // The page displays current stars / target. The shared evaluator
        // checks completion separately against the configured threshold.
        if (kind === 13044) {
            const stars = readDraftField(state, 'entrust')?.records?.[a]?.entrust_star ?? 0
            ensure(
                Number.isSafeInteger(stars) && stars >= 0 && stars <= 3,
                'Invalid commission star history',
                ErrorCode.GameConfig,
            )
            return stars
        }
        if (kind === 13025) {
            const key = `${a}:${b}`
            if (!this.productionTargets.has(key)) {
                const buildings = this.tables.get('home_building').filter((x) => x.groupId === a)
                const groups = new Set(
                    buildings.map((x) => this.tables.find('home_building_production', x.id)?.groupId).filter(Boolean),
                )
                this.productionTargets.set(
                    key,
                    this.tables
                        .get('products')
                        .filter((x) =>
                            String(x.group)
                                .split('|')
                                .some((g) => groups.has(Number(g))),
                        )
                        .map((x) => ({
                            id: x.id,
                            count: String(x.rewardId)
                                .split('|')
                                .reduce((sum, token) => {
                                    const [type, id, count] = token.split('#').map(Number)
                                    return sum + (type === 3 && id === b ? count : 0)
                                }, 0),
                        }))
                        .filter((x) => x.count > 0),
                )
            }
            return this.productionTargets
                .get(key)
                .reduce(
                    (n, x) =>
                        n + (readDraftField(readDraftBranch(state, 'home'), 'craftCounts')?.[x.id] ?? 0) * x.count,
                    0,
                )
        }
        // TODO: cumulative activity gameplay conditions require authoritative event counters.
        return null
    }
    commonTimes(now, state = undefined) {
        const times = new Map(),
            definitions = staticTimeRows(this.tables)
        for (const row of this.rows) {
            if (!row.timelimit) continue
            const w = this.tours.presentationWindow(this.window(row, now), state, row)
            mergeCommonTime(times, {
                time_id: row.timelimit,
                start_time: String(w.start_time),
                end_time: String(w.end_time),
            })
        }
        if (definitions) {
            // Keep the existing explicit activity extension policy above; seed
            // unrelated static IDs without reverting those presentation windows.
            for (const row of definitions)
                if (!times.has(row.id))
                    mergeCommonTime(times, {
                        time_id: row.id,
                        start_time: configTime(row.startTime),
                        end_time: configTime(row.endTime),
                    })
        } else {
            for (const row of shopTimeDefinitions(this.tables)) mergeCommonTime(times, row)
        }
        for (const source of this.commonTimeSources)
            for (const row of source(now).data_list) mergeCommonTime(times, row)
        for (const row of mallCommonTimeDefinitions(this.tables)) mergeCommonTime(times, row)
        for (const row of conditionCommonTimes(this.tables, now)) mergeCommonTime(times, row)
        for (const row of massKiboCommonTimes(this.tables)) mergeCommonTime(times, row)
        for (const row of ptShopCommonTimes(this.tables, now)) if (!times.has(row.time_id)) mergeCommonTime(times, row)
        // Unknown mall IDs still need explicit policy or authorized definitions.
        return { data_list: [...times.values()] }
    }
    // Admission needs the selected activity's ledger, not a projection of
    // every activity and reward. Only a wire snapshot supplies reward facts.
    prepareEntry(state, row, now, facts) {
        // A combat reward can open a card for the first time on a shared
        // account snapshot. Existing read-only cards need no copy.
        if (!readDraftField(state, 'activities')?.[row.id]?.opened) editStatePath(state, ['activities', row.id])
        const entry = this.entry(state, row.id)
        entry.opened ||= now
        const data = {}
        if (row.type === 1) {
            const days = this.tables.get('game_events_day_attendance').filter((x) => x.eventId === row.systemId)
            if ((!entry.sign.time || this.day(entry.sign.time) < this.day(now)) && entry.sign.count < days.length) {
                entry.sign.count++
                entry.sign.time = now
                entry.sign.hidden = false
            }
            data.sign = { count: entry.sign.count, time: entry.sign.time, show: !entry.sign.hidden }
        } else if (row.type === 3 || row.type === 4) {
            data[row.type === 3 ? 'daily_sign' : 'version_sign'] = attendanceSnapshot(
                this.tables,
                entry,
                row,
                now,
                (time) => this.day(time),
            )
        } else if (row.type === 30) {
            data.submit_item_task = activitySubmissionSnapshot(this, entry, row, now)
        } else if (row.type === 40 && this.doubleDrops.has(row.id))
            data.double_drop = doubleDropSnapshot(this, entry, this.doubleDrops.get(row.id), now)
        else if (row.type === 60) {
            const g = this.growup.ensure(entry, row.systemId)
            if (facts) data.grow_up = growupPresentation(this.tables, g, row.systemId, entry.growupArchive)
        } else if (row.type === 80) data.tour_group = this.tours.snapshot(entry, row, now)
        else if (row.type === 150) data.activity_follow = followActivitySnapshot(this.tables, entry, row)
        else if (row.type === 130 && facts)
            data.kibo_survey = kiboSurveySnapshot(this.external, state, row.id, now, facts)
        return { entry, data }
    }
    // Only a normal entry can retire a card. Do not use completed-but-unpaid
    // targets, the 35-target milestone, or a count of stale receipt IDs.
    refreshRewardCards(state) {
        const activities = readDraftField(state, 'activities')
        if (!activities) return
        for (const [id, row] of this.receiptCards) {
            const entry = activities[id]
            if (!entry || entry.removedByCapture === true) continue
            const rewards = this.rewardsByGroup.get(id)
            const closed =
                row.type === 70
                    ? claimedAll(this.tables.get('seven_day_target_reward'), entry.nday_totals) &&
                      claimedAll(this.ndayModel(row).targets, entry.nday_claims) &&
                      (!rewards?.length || claimedAll(rewards, entry.claims))
                    : claimedAll(rewards, entry.claims)
            if (closed === (entry.rewardCardClosed === true)) continue
            const writable = editStatePath(state, ['activities', id])
            if (closed) writable.rewardCardClosed = true
            else delete writable.rewardCardClosed
        }
    }
    rewardCardClosed(state, id) {
        if (!this.removableCards.has(id)) return false
        const entry = readDraftField(state, 'activities')?.[id]
        return entry?.removedByCapture === true || (this.receiptCards.has(id) && entry?.rewardCardClosed === true)
    }
    activityRow(state, row, now, rankFacts, freshEntry = false) {
        const facts = new Map()
        const { entry, data } = this.prepareEntry(state, row, now, facts)
        if (row.type === 3 && closeCompletedAttendance(this.tables, entry, row, freshEntry)) return null
        const paidFollow = row.type === 150 ? paidFollowReward(this.tables, row, data.activity_follow) : undefined
        const rewards = (this.rewardsByGroup.get(row.id) ?? []).map((x) => {
            if (x.id === paidFollow) return { id: x.id, val: 0, state: 2, flag: 1 }
            const result = this.finishConditionResult(
                    x.finishCondition,
                    state,
                    row.id,
                    rankFacts,
                    now,
                    false,
                    x.para,
                    facts,
                ),
                val = row.type === 60 ? growupRewardDisplay(entry, result) : (result.wireValue ?? 0)
            const status = entry.claims.includes(x.id) ? 2 : result.complete === true ? 1 : 0
            const tokens = result.program.ast?.tokens
            const direct =
                status === 1 &&
                tokens?.[0] === 61014 &&
                teachingRewardSource(this.external, state, tokens[1], tokens[2], row.id) === 'course'
            // A recorded claim can survive a reset of the activity's live counters.
            const displayed = status === 2 && x.recordProgress === 1 ? Math.max(val, x.para) : val
            return { id: x.id, val: displayed, state: status, flag: Number(direct) }
        })
        const share = appShareRewardId(row)
        return {
            id: row.id,
            time: entry.opened,
            data,
            rewards,
            quick_unlock_status: entry.quick_unlock_status ?? 0,
            ...(share && { app_share_reward_fetched: Number(entry.claims.includes(share)) }),
        }
    }
    snapshot(state, now, context) {
        const rankFacts = this.rankFacts(
            context?.state === state && context.now === now ? context : { state, now, id: context?.id },
        )
        if (context?.freshEntry) this.refreshRewardCards(state)
        state.activityDay = this.day(now)
        const confs = this.rows
                .filter((row) => !this.guideIssues.has(row.id))
                .map((row) => this.tours.presentationWindow(this.window(row, now), state, row)),
            activitys = [],
            removed = [...this.guideIssues.keys()]
        // This synchronous observation only initializes activity data; it
        // never changes the prepared system ledger. Keep the common gate
        // local to this pass, with ordinary per-row conditions still fresh.
        let checkedSystem = false,
            systemOpen
        const systemGate = () => {
            // Preserve the existing pre-bootstrap fallback without memoizing
            // a decision based on raw player/task fields.
            if (readDraftField(state, 'systemUnlockProgress') === undefined)
                return activitySystemUnlocked(this.tables, state)
            if (!checkedSystem) {
                systemOpen = activitySystemUnlocked(this.tables, state)
                checkedSystem = true
            }
            return systemOpen
        }
        for (const row of this.rows) {
            // GameEventStore creates entries only from ActivitySync.confs.
            // Neither a current static row nor CommonTime creates the card.
            if (this.guideIssues.has(row.id)) continue
            if (this.rewardCardClosed(state, row.id)) {
                removed.push(row.id)
                continue
            }
            if (
                !this.active(row, state, now, systemGate) &&
                !(row.type === 80 && this.tours.hasRuns(state.activities?.[row.id]))
            )
                continue
            // Do not dereference null subtype data in the client's specialized stores.
            if ([8, 20, 50].includes(row.type) || (row.type === 40 && !this.doubleDrops.has(row.id))) {
                this.prepareEntry(state, row, now)
                continue
            }
            const activity = this.activityRow(state, row, now, rankFacts, context?.freshEntry)
            if (activity) activitys.push(activity)
            else removed.push(row.id)
        }
        // 10400's del_activitys also evicts a card cached before this capability
        // restriction. This is a client projection, never deletion of save data.
        return { confs, activitys, del_activitys: removed }
    }
    due(state, now) {
        return (
            (!!readDraftField(state, 'activities') && state.activityDay !== this.day(now)) || this.tours.due(state, now)
        )
    }
    growupAssistants(activityId, g) {
        // OnSync_AssistCharacter populates the client cache independently
        // of the training option assignments carried by 10400.
        return { activity_id: activityId, starting_id: g.cur_starting_id, train_datas: g.assist_chars }
    }
    notifyGrowupTurn(c, row, g, result = {}) {
        c.pushBefore('CSProtoSyncGrowupTrainAssistCharData', this.growupAssistants(row.id, g))
        const daySnapshot = result.dayChanged ? (result.daySnapshot ?? g.day_start_snapshot) : undefined
        this.notifyOne(c, row, result.refreshRun, { daySnapshot })
    }
    // Use only for actions local to one event. The client already knows
    // its config from login. Keep calendar rollover on the full path.
    notifyOne(c, row, forceExtras = false, { daySnapshot, skipEconomy = false } = {}) {
        const full = this.due(c.state, c.now)
        if (!full && this.rewardCardClosed(c.state, row.id)) return
        const activity = full ? null : this.activityRow(c.state, row, c.now, this.rankFacts(c))
        if (row.type === 60) {
            // Travel navigation and exam snapshots do not change the shop or wallet.
            if (!full && !skipEconomy) {
                publishGrowupCredit(c, this, forceExtras, [row])
                publishGrowupShop(c, this, forceExtras, [row])
            }
            // OnSync_DayChange samples the OLD IsInTrial before 10400
            // replaces CurStage and CurTrialStage, even on calendar rollover.
            if (daySnapshot)
                c.pushBefore('CSProtoActivityGrowUpDayChangeSync', {
                    activity_id: row.id,
                    snapshot: growupDayStartPresentation(c.tables, daySnapshot),
                })
        }
        if (full) return this.notify(c, true)
        // Do not let a prior full snapshot suppress a later return to that state.
        delete c.state.activitySyncSignature
        c.pushBefore('CSProtoActivitySync', activity ? { activitys: [activity] } : { del_activitys: [row.id] })
    }
    notifyAbyssStars(c, level, previous, current) {
        const rewards = this.abyssRewards.get(level)
        if (!rewards) return
        const sent = new Set()
        for (const { row, stars, id } of rewards) {
            if (previous >= stars || current < stars || sent.has(row.id) || this.guideIssues.has(row.id)) continue
            if (
                readDraftField(c.state, 'activities')?.[row.id]?.claims?.includes(id) ||
                !this.active(row, c.state, c.now)
            )
                continue
            if (this.due(c.state, c.now)) return this.notify(c, true)
            this.notifyOne(c, row)
            sent.add(row.id)
        }
    }
    notifyLevelChange(c, previousLevel) {
        if (this.due(c.state, c.now)) return this.notify(c, true)
        for (const row of this.levelEvents) {
            if (!this.guideIssues.has(row.id) && this.active(row, c.state, c.now)) this.notifyOne(c, row)
        }
        // A newly visible card may have no level-based rewards of its own.
        // Compare the same predicates with only the player's level changed.
        if (this.levelGates.length && Number.isSafeInteger(previousLevel)) {
            const before = Object.create(c.state, { player: { value: { basic_info: { lv: previousLevel } } } })
            for (const row of this.levelGates) {
                if (this.guideIssues.has(row.id) || !this.active(row, c.state, c.now)) continue
                if (!this.unlocked(row, before, () => true)) this.notifyOne(c, row)
            }
        }
        this.nday(c.state, c.now, (snapshot) => c.pushBefore('SCProtoNDayInfoSync', snapshot))
    }
    notify(c, force = false, { trialHistoryId } = {}) {
        // Calendar rollover may advance unrelated sign-in and cultivation
        // ledgers. Only detach them when a full combat-time refresh is due.
        if (c.state.activities && Object.isFrozen(c.state.activities))
            c.state.activities = structuredClone(c.state.activities)
        this.syncGrowupHistory(c)
        // Final live examination: install the history after 10424 and before
        // 10400 changes the client from examination to settlement.
        if (trialHistoryId)
            c.pushBefore('CSProtoSyncArchiveGrowupData', growupArchiveSnapshot(this, c.state, [trialHistoryId]))
        const fullDay = force || !c.state.activitySyncSignature || c.state.activityDay !== this.day(c.now)
        let dayDelta
        const activity = this.snapshot(c.state, c.now, c),
            nday = this.nday(
                c.state,
                c.now,
                fullDay
                    ? undefined
                    : (delta) => {
                          dayDelta = delta
                      },
            )
        const signature = createHash('sha256')
            .update(JSON.stringify([activity, nday]))
            .digest('hex')
        if (force || signature !== c.state.activitySyncSignature) {
            c.state.activitySyncSignature = signature
            const tourTimes = JSON.stringify(
                activity.confs.filter((conf) =>
                    this.rows.some((row) => row.id === conf.activity_id && row.type === 80),
                ),
            )
            if (tourTimes !== c.state.kiboTourPresentationSignature) {
                c.state.kiboTourPresentationSignature = tourTimes
                c.pushBefore('CSProtoSyncCommonTimeConf', this.commonTimes(c.now, c.state))
            }
            c.pushBefore('CSProtoActivitySync', activity)
            const dayPacket = fullDay ? nday : dayDelta
            if (dayPacket) c.pushBefore('SCProtoNDayInfoSync', dayPacket)
        }
        publishGrowupCredit(c, this, force)
        publishGrowupShop(c, this, force)
    }
    growupHistorySnapshots(state, now) {
        return this.rows
            .filter((x) => x.type === 60 && !this.guideIssues.has(x.id) && this.active(x, state, now))
            .map((row) => this.growup.endQuery(this.growup.ensure(this.entry(state, row.id), row.systemId), row.id))
    }
    syncGrowupHistory(c, force = false) {
        for (const payload of this.growupHistorySnapshots(c.state, c.now)) {
            const entry = this.entry(c.state, payload.activity_id)
            const signature = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
            if (force || entry.growupHistorySyncSignature !== signature) {
                entry.growupHistorySyncSignature = signature
                c.pushBefore('CSProtoActivityGrowUpEndQuerySync', payload)
            }
        }
    }
    ndayModel(row) {
        if (this.sevenDayModel) return this.sevenDayModel
        const days = new Map(
            this.tables
                .get('seven_day_target_group')
                .filter((g) => g.event_id === row.id)
                .map((g) => [g.group, g.day]),
        )
        const targets = this.tables
            .get('seven_day_target')
            .filter((x) => days.has(x.group))
            .map((x) => ({
                ...x,
                day: days.get(x.group),
                program: x.isTop
                    ? null
                    : compileCurrentFinishCondition(this.external, x.condition, {
                          scope: 'event-reward',
                          activityId: row.id,
                          target: x.param,
                          resolveScoped: (tokens) => ndayRule(this.external, tokens) ?? this.resolveFinishLeaf(tokens),
                      }),
            }))
        // Keep table order for 10772. A page award depends on its own
        // group, while a 10771 day may cover more than one group.
        const byDay = new Map(),
            members = new Map(),
            tops = []
        for (const [index, target] of targets.entries()) {
            if (!byDay.has(target.day)) byDay.set(target.day, [])
            byDay.get(target.day).push(index)
            if (target.isTop) tops.push(index)
            else {
                if (!members.has(target.group)) members.set(target.group, [])
                members.get(target.group).push(target.id)
            }
        }
        this.sevenDayModel = { targets, byDay, members, tops, lastDay: Math.max(...days.values()) }
        return this.sevenDayModel
    }
    ndayRewardStates(entry, count) {
        return this.tables.get('seven_day_target_reward').map((row) => ({
            id: row.id,
            state: entry.nday_totals.includes(row.id) ? 2 : count >= row.count ? 1 : 0,
        }))
    }
    nday(state, now, onChange, { forClaim = false } = {}) {
        const row = this.rows.find((x) => x.type === 70)
        if (!row || (!forClaim && this.rewardCardClosed(state, row.id)) || !this.active(row, state, now)) return null
        const activities = readDraftField(state, 'activities')
        const old = activities?.[row.id]
        const entry = {
            ...(old ?? { claims: [], sign: { count: 0, time: 0, reward_count: 0 } }),
            opened: old?.opened || now,
            nday_claims: old?.nday_claims ?? [],
            nday_totals: old?.nday_totals ?? [],
            nday_finished: [...(old?.nday_finished ?? [])],
            nday_progress: { ...old?.nday_progress },
        }
        let changed = !old?.opened || !old.nday_progress || !old.nday_finished || !old.nday_claims || !old.nday_totals
        const { targets, lastDay, members, tops } = this.ndayModel(row)
        const today = this.day(now)
        const unlock_day = Math.min(lastDay, today - this.day(entry.opened) + 1)
        // 10772 is a per-ID merge. Never send default zeros for the
        // optional calendar or aggregate fields on a progress-only update.
        const updates = onChange && !changed && state.activityDay === today ? new Set() : null
        const evaluate = currentFinishEvaluator(
            {
                tables: this.external,
                state,
                activityId: row.id,
                now,
                readScoped: (ctx, leaf) =>
                    leaf.sourceKey === 'nday'
                        ? readNday(ctx, leaf.tokens)
                        : this.readFinishLeaf(leaf.tokens, state, row.id, undefined, now),
            },
            'event-reward',
        )
        const finished = new Set(entry.nday_finished),
            claimed = new Set(entry.nday_claims)
        let total_count = 0
        const target_infos = targets.map((x) => {
            const unlocked = x.day <= unlock_day
            const value = unlocked && !x.isTop && !finished.has(x.id) ? evaluate(x.program).rawValue : null
            const previous = entry.nday_progress[x.id] ?? 0
            const progress = unlocked ? Math.max(previous, value ?? 0) : 0
            if (progress > previous) {
                entry.nday_progress[x.id] = progress
                updates?.add(x.id)
                changed = true
            }
            if (value !== null && progress >= x.param) {
                finished.add(x.id)
                updates?.add(x.id)
                entry.nday_finished.push(x.id)
            }
            const done = finished.has(x.id)
            if (!x.isTop && (claimed.has(x.id) || done)) total_count++
            return {
                id: x.id,
                progress,
                state: claimed.has(x.id) ? 2 : done ? 1 : 0,
            }
        })
        for (const index of tops) {
            const x = targets[index],
                siblings = members.get(x.group)
            // LOCAL 32001 counts as soon as its page is complete, independently of claiming it.
            const complete =
                finished.has(x.id) ||
                claimed.has(x.id) ||
                (x.day <= unlock_day && siblings?.length && siblings.every((id) => finished.has(id) || claimed.has(id)))
            if (complete) total_count++
            if (complete && !finished.has(x.id)) {
                entry.nday_finished.push(x.id)
                updates?.add(x.id)
            }
            const wire = target_infos[index]
            wire.progress = complete ? x.param : 0
            wire.state = claimed.has(x.id) ? 2 : complete ? 1 : 0
        }
        const total_infos = this.ndayRewardStates(entry, total_count)
        const snapshot = { unlock_day, total_count, target_infos, total_infos }
        if (changed || old.nday_finished.length !== entry.nday_finished.length) {
            // Open the writable branch before publishing the row. Spreading
            // the borrowed view would leave sibling activity records frozen.
            state.activities = { ...state.activities, [row.id]: entry }
            if (updates) {
                const delta = { target_infos: target_infos.filter((target) => updates.has(target.id)) }
                if (old.nday_finished.length !== entry.nday_finished.length) {
                    delta.total_count = total_count
                    delta.total_infos = total_infos
                }
                onChange(delta)
            } else onChange?.(snapshot)
        }
        return snapshot
    }
    requireGuideConfiguration(row) {
        const issues = this.guideIssues.get(row.id) ?? []
        ensure(
            !issues.some((x) => x.table === 'task'),
            'Activity guide task configuration unavailable',
            ErrorCode.TaskConfFail,
        )
        ensure(
            !issues.some((x) => x.table === 'dungeon'),
            'Activity guide dungeon configuration unavailable',
            ErrorCode.DungeonConfNotExist,
        )
        ensure(!issues.length, 'Activity cultivation configuration unavailable', ErrorCode.GrowUpConfNoExist)
    }
    require(state, now, id, types) {
        const row = this.rows.find((x) => x.id === id)
        ensure(row, 'Unknown activity', ErrorCode.ActivityNotFond)
        ensure(this.active(row, state, now), 'Activity is locked or outside its time window', ErrorCode.ActivityNotOpen)
        this.requireGuideConfiguration(row)
        if (types) ensure(types.includes(row.type), 'Wrong activity type', ErrorCode.ActivityTypeNotEqual)
        const { entry, data } = this.prepareEntry(state, row, now)
        return { row, entry, data }
    }
}
