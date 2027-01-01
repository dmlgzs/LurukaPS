import { bindRequestWrites, flushRequestWrites, requestWriteDraft, requestRuntimeChanged } from './request-writes.js'
import { RequestProjections } from './request-projections.js'
import { forkAchievementSources, carryAchievementObservation } from './dirty-rows.js'
import { invokeResourceHandler } from './currency-spending-context.js'
import { queryDraft, readDraftField, aliasQueryDraft } from './query-draft.js'
import { ordinaryRequestQuiet, entryObservation, sceneObservation } from './scene-observation.js'
import { SyncPlan } from './sync-plan.js'
import { refreshRandomHabitats } from './world-random-habitats.js'
import { refreshWorldDailyCollections } from './world-daily-collections.js'
import { refreshWorldEnemyRespawns } from './world-enemy-respawn.js'
import { prepareWeeklyRareKibo } from './world-weekly-rare-kibo.js'
import { refreshWorldBossRespawns } from './world-boss-respawn.js'
import { publishWorldBossDaily } from './world-boss-daily.js'
import { refreshTaskProgress, taskVisibleAtLevel } from './tasks.js'
import { notifyBattlePassTasks } from './battle-pass-tasks.js'
import { notifyActive } from './daily-active.js'
import { notifySocialWheel } from './social-wheel.js'
import { notifyEscBackground } from './esc-background.js'
import { notifyPamiMail } from './pami-mail.js'
import { recordedRequestInputs } from './condition-change-dependencies.js'
import { requestWritePaths } from './entity-layout.js'
import { requestRuntimePaths } from './request-writes.js'
export const creationRequestNames = new Set([
    'CSProtoTryCreateWorldObj',
    'CSProtoClientCreateWorldItem',
    'CSProtoClientCreateMonster',
])
export const presenceRequestNames = new Set([
    ...creationRequestNames,
    'CSProtoTryDeleteWorldObj',
    'CSProtoClientDeleteAgent',
])
const worldRequestNames = new Set([...presenceRequestNames, 'CSProtoMapLoadFinish', 'CSProtoGamePause'])

// Native movement/telemetry transactions are executed by RequestKernel.transact
// through the existing Store draft adapter. Only row-reactive scene commands
// need the row-work program below.
export function trySceneCommand(game, session, entry, frame, request, handler, now, ms, isCurrent) {
    // First-time playable rosters allocate a container in the store transaction.
    if (entry.name === 'CSProtoClientCreateMonster' && request.play_id) return
    if (worldRequestNames.has(entry.name))
        return tryWorldCommand(game, session, entry, frame, request, handler, now, ms, isCurrent)
}

const conditionOrder = [
    'equipment',
    'attributes',
    'journey',
    'active',
    'battlePass',
    'achievements',
    'shortcuts',
    'home',
]
const ignoredHeaders = new Set(['combatEnemyPresentations', 'tasks', 'achievements', 'journey'])
const presenceStateFields = new Set([
    'worldObjectAoi',
    'worldHabitatRuntime',
    'combat.enemyActivations',
    'combat.nextEnemyGeneration',
])
function purePresence(changes) {
    return changes.rows.every(
        (row) =>
            (row.source === '@state' &&
                (presenceStateFields.has(row.key) || row.key.startsWith('combatEnemyPresentations.'))) ||
            (row.source === 'home' && row.key === 'head' && row.fields.every((field) => field === 'productionWork')),
    )
}
function worldProgram(game) {
    return {
        repository: { open: (owner, context) => context.preparedSnapshot },
        effects: {
            flush: (work, context) => game.equipmentCommand.effects.flush(work, context),
        },
        project(view, result, { operation: c, entry, frame }) {
            const conditionPackets = conditionOrder.flatMap((key) => c.conditionPackets.get(key) ?? []),
                packets = [
                    ...c.before,
                    ...conditionPackets,
                    ...(entry.rsp
                        ? [game.packet(entry.id, result || {}, { seq: frame.seq, pushSeq: frame.pushSeq }, c.plan)]
                        : []),
                    ...c.after,
                ],
                output = game.syncOptimization ? c.plan.finish(packets, entry.name) : packets
            for (const packet of output) void packet.payload
            c.stats.rows = view.rows.length
            c.projections.stats = c.stats
            return c.projections.finish(output, true)
        },
    }
}
function tryWorldCommand(game, session, entry, frame, request, handler, now, ms, isCurrent) {
    // Scene-only sessions keep the existing native fast path. Reuse the row
    // effects index only after a command actually needed to build it.
    if (
        !game.equipmentCommand ||
        game.sceneKernel === false ||
        !session.entered ||
        !game.store.requestReady(session.id, { defer: true, logDeferred: true })
    )
        return
    if (
        game.teamV2.roomFor(session.id) ||
        game.legacyMatchTeams.membership(session.id) ||
        game.legacyMatchTeams.roomFor(session.id)
    )
        return
    const prior = session.requestObservation,
        observed =
            prior?.tables === game.tables && prior.owner === session.id && prior.connection === session.token
                ? prior
                : undefined,
        initial = observed ? undefined : entryObservation(game, session)
    if (!observed && !initial) return
    const snapshot = game.store.openRequest(String(session.id), {
            messageId: entry.id,
            reuseScene: true,
            nativeDraft: true,
        }),
        base = snapshot.base()
    const inputs = recordedRequestInputs(game.store.requestSources(session.id))
    // These sources can admit tasks or systems through the original imperative
    // unlock pipeline. Keep that boundary until it has declarative dependencies.
    if (
        inputs.some(
            (path) =>
                path === '*' ||
                [
                    'tasks',
                    'taskRecords',
                    'systemUnlockProgress',
                    'player.basic_info',
                    'player.attr_infos',
                    'activities',
                ].some((root) => path === root || path.startsWith(root + '.')),
        )
    )
        return
    const presence = presenceRequestNames.has(entry.name)
    if (
        entry.name === 'CSProtoGamePause' &&
        (Object.keys(base.combat?.serverBreaks ?? {}).length ||
            ['jointStrikes', 'breakCombines'].some((key) =>
                Object.values(base.combat?.[key] ?? {}).some((row) =>
                    ['window', 'attacking', 'finisher'].includes(row?.phase),
                ),
            ))
    )
        return
    if (
        base.sharedTeamRun ||
        base.storyCampaign ||
        base.entrust?.run ||
        base.trialGroup ||
        base.abyssRun ||
        base.cultTrial ||
        base.combat?.npcDuel ||
        (base.combat &&
            (!base.combat.runtimeEpoch ||
                base.nextCombatRuntimeEpoch === undefined ||
                base.combat.runtimeActivatedAtMs === undefined)) ||
        (creationRequestNames.has(entry.name) &&
            (base.combat?.map_id !== base.world.map_id ||
                !base.combat?.runtimeEpoch ||
                base.nextCombatRuntimeEpoch === undefined ||
                base.combat.runtimeActivatedAtMs === undefined))
    )
        return
    const quiet = ordinaryRequestQuiet(game, session, base, (observed ?? initial).now, now, ms, {
        handlesCalendar: true,
    })
    if (!quiet) return
    const draft = queryDraft(base, true, true),
        state = requestWriteDraft(forkAchievementSources(base, draft.state, true), {
            ignore: ignoredHeaders,
            read: readDraftField,
            alias: aliasQueryDraft,
        }),
        projections = new RequestProjections(game, session, now),
        before = [],
        after = [],
        conditionPackets = new Map(),
        plan = new SyncPlan(game.protocol, session)
    projections.consumesSources = true
    let channel
    const emit = (target, name, value, meta = {}) => {
        const { worldObjectsOnly, worldPoseOnly, ...wireMeta } = meta
        target.push(game.packet(name, value, wireMeta, plan))
        if (name === 'CSProtoWorldMapSync')
            game.appendScenePacketContext(session, state, target, value, meta, emit, now)
    }
    const target = () => {
        if (!channel) return before
        if (!conditionPackets.has(channel)) conditionPackets.set(channel, [])
        return conditionPackets.get(channel)
    }
    const c = {
        id: session.id,
        state,
        tables: game.tables,
        now,
        arena_now_ms: ms,
        randomInt: game.rng,
        combatSessionId: session.token,
        refreshLocks: session.refreshLocks,
        connectionKey: session.token,
        requestKey: frame.seq ? session.token + ':' + entry.id + ':' + frame.seq : null,
        requestSequence: frame.seq,
        activityCatalog: game.activities,
        combatSnapshotsHandled: true,
        before,
        after,
        conditionPackets,
        projections,
        plan,
        pending: new Map(),
        achievementChanges: new Set(),
        newAchievements: new Set(),
        achievementDeadlines: new Map(),
        stats: {
            path: presence ? 'presence' : 'scene',
            heroes: 0,
            pets: 0,
            observers: {},
        },
        group(name, action) {
            const previous = channel
            channel = name
            try {
                return action()
            } finally {
                channel = previous
            }
        },
        pushBefore: Object.assign((name, value) => emit(target(), name, value), { combatSnapshotStream: before }),
        push: Object.assign((name, value) => emit(after, name, value, { pushSeq: frame.pushSeq }), {
            combatSnapshotStream: after,
        }),
        pushWorldObjects: (value, { before: early = false } = {}) =>
            emit(early ? before : after, 'CSProtoWorldMapSync', value, { worldObjectsOnly: true }),
        replace(name, value) {
            const rows = target(),
                id = game.protocol.byName.get(name).id,
                at = rows.findIndex((row) => row.id === id),
                packet = game.packet(name, value, {}, plan)
            if (at < 0) rows.push(packet)
            else rows[at] = packet
        },
        projectAchievementChanges(ids, finished) {
            for (const id of ids) c.achievementChanges.add(id)
            for (const id of finished) c.newAchievements.add(id)
        },
        stageProjection: (key, value) => projections.set(key, value),
        readProjection: (key) => projections.get(key),
    }
    const unlockRevision = readDraftField(base, 'systemUnlockProgress')?.revision ?? 0,
        unlockChanged = projections.get('scene.unlockRevision') !== unlockRevision
    return game.requests.execute(
        session.id,
        (work) => {
            bindRequestWrites(state, work, snapshot.header, snapshot.captureField)
            if (inputs.length) work.fact('request.sources', { paths: inputs })
            if (quiet.idleClock) {
                const home = work.get('home', 'head')
                work.patch('home', 'head', { productionWork: { ...home.productionWork, settledAt: quiet.idleClock } })
                state.home.productionWork = { ...state.home.productionWork, settledAt: quiet.idleClock }
            }
            if (quiet.calendarReady) refreshWorldDailyCollections(c)
            if (creationRequestNames.has(entry.name)) {
                refreshWorldBossRespawns(c, { force: true })
                refreshRandomHabitats(c, { before: true })
                refreshWorldEnemyRespawns(c, { force: true })
                prepareWeeklyRareKibo(c)
            }
            const result = invokeResourceHandler(handler, c, request)
            publishWorldBossDaily(c)
            refreshWorldBossRespawns(c)
            if (unlockChanged) {
                notifyEscBackground(c)
                notifySocialWheel(c)
                notifyPamiMail(c, entry.name)
                projections.set('scene.unlockRevision', unlockRevision)
            }
            if (initial) {
                const tasks = refreshTaskProgress(game.tables, state).filter(
                    (task) =>
                        taskVisibleAtLevel(game.tables, state, task) &&
                        task.task_id !== state.pendingTaskStorySync?.task_id,
                )
                if (tasks.length) c.push('CSProtoTaskSync', { tasks })
                notifyActive(c)
                game.noviceTasks?.notify(c)
            }
            if (initial || unlockChanged) notifyBattlePassTasks(c)
            game.equipmentCommand.effects.flush(work, { context: { operation: c } })
            refreshRandomHabitats(c)
            refreshWorldEnemyRespawns(c, { checkBlocked: true })
            prepareWeeklyRareKibo(c)
            return result
        },
        {
            program: (game.worldCommand ??= worldProgram(game)),
            operation: c,
            entry,
            frame,
            preparedSnapshot: snapshot,
            messageId: entry.id,
            isCurrent,
            asyncCommit: !!isCurrent,
            contextFields: true,
            defer: (changes) => {
                const deferred = !!isCurrent && !game.store.db.memory && presence && purePresence(changes)
                c.stats.deferred = deferred
                return deferred
            },
            logDeferred: true,
            observation:
                game.tables.find('world_city', base.world.map_id)?.type === 1
                    ? sceneObservation(game, session, now, ms)?.key
                    : undefined,
            runtimeState: (changes) =>
                snapshot.readonlyRuntime(
                    draft.projection(true, [...requestWritePaths(changes.rows), ...requestRuntimePaths(state)]),
                ),
            prepareRuntime(runtime) {
                carryAchievementObservation(
                    base,
                    runtime,
                    readDraftField(runtime, 'achievements')?.entries,
                    readDraftField(runtime.player, 'sbag_infos')?.items,
                    game.tables,
                    now,
                    c.achievementDeadlines,
                )
            },
            captureRuntime: () => requestRuntimeChanged(state),
            preserveObservation: () => !initial,
            prepareIndex(index, target) {
                carryAchievementObservation(
                    base,
                    target,
                    index.collections.get('achievements.entries')?.value,
                    index.collections.get('player.sbag_infos.items')?.value,
                    game.tables,
                    now,
                    c.achievementDeadlines,
                )
            },
        },
    )
}
