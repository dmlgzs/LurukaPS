import { RequestEffects } from './request-effects.js'
import { RequestProjections } from './request-projections.js'
import { bindRequestWrites, flushRequestWrites, requestStateWrite, requestHeaderWrite } from './request-writes.js'
import { queryDraft, readDraftField } from './query-draft.js'
import { petView } from './roster-draft.js'
import { linkedPets } from './roster-index.js'
import { carryAchievementObservation, forkAchievementSources, observeRows } from './dirty-rows.js'
import { achievementCatalogue, notifyAchievementSelection, publishSelectedAchievements } from './achievements.js'
import {
    journeyModel,
    observeJourney,
    selectedJourneySnapshot,
    insertJourneyUnlock,
    journeyVisibility,
} from './journey.js'
import { activeCatalogue, notifyActive } from './daily-active.js'
import { notifyChangedBattlePassTasks } from './battle-pass-tasks.js'
import { refreshTaskProgress, taskVisibleAtLevel } from './tasks.js'
import { syncBattle } from './battle.js'
import { homePayload } from './home.js'
import { pruneItemShortcuts, shortcutSnapshot } from './shortcuts.js'
import { SyncPlan } from './sync-plan.js'
import { ordinaryRequestQuiet } from './scene-observation.js'
import { invokeResourceHandler } from './currency-spending-context.js'
import {
    conditionDependencies,
    journeyDependencies,
    conservativeConditionDependencies,
} from './condition-change-dependencies.js'

const stateRead = (key, test) => ({ source: '@state', key, ...(test ? { test } : {}) })
const order = ['equipment', 'attributes', 'journey', 'active', 'battlePass', 'achievements', 'shortcuts', 'home']

// The rules only read the tables, so every game on the same tables shares them.
// Building them takes tens of milliseconds; the start-up rehearsal pays for it.
const rules = new WeakMap()
export function prepareEquipmentRules(game) {
    if (!rules.has(game.tables)) rules.set(game.tables, createEquipmentRules(game))
    return rules.get(game.tables)
}
function createEquipmentRules(game) {
    const definitions = [],
        unresolved = [],
        achievements = achievementCatalogue(game.tables),
        journey = journeyModel(game.tables),
        active = activeCatalogue(game.tables)
    function goal(scope, id, dependencies) {
        if (!dependencies) unresolved.push({ scope, id })
        definitions.push({
            id: scope + ':' + id,
            reads: dependencies ?? conservativeConditionDependencies,
            run(work, batch, { operation: c }) {
                if (scope === 'journey' && readDraftField(c.state, 'journey')?.targets?.[id]?.complete) return
                if (
                    scope === 'achievements' &&
                    readDraftField(c.state, 'achievements')?.entries?.[id]?.finishTime &&
                    achievements.rules.get(id).conditionProgram.projection !== 'all-one-vector'
                )
                    return
                let ids = c.pending.get(scope)
                if (!ids) c.pending.set(scope, (ids = new Set()))
                ids.add(id)
            },
        })
    }
    definitions.push({
        id: 'equipment.attributes',
        reads: [{ source: 'ornaments', fields: ['lv', 'grade', 'quality', 'id', 'wear_hero', 'infos', 'affixes'] }],
        run(work, batch, { operation: c }) {
            const heroes = readDraftField(c.state.player, 'heros_info').heros,
                heroIds = new Set(heroes.map((hero) => hero.guid)),
                actorIds = new Set()
            for (const row of batch.rows)
                for (const item of [row.before, row.after])
                    if (item?.wear_hero && heroIds.has(item.wear_hero)) actorIds.add(item.wear_hero)
            if (!actorIds.size) return
            const owners = new Set(actorIds)
            for (const pet of linkedPets(petView(c.state))) if (owners.has(pet.hero_id)) actorIds.add(pet.guid)
            for (const id of actorIds) work.dirtyActor(id)
            c.group('attributes', () =>
                syncBattle({ ...c, push: c.pushBefore }, { actorIds, refreshActorIds: actorIds }),
            )
            c.stats.heroes += owners.size
            c.stats.pets += actorIds.size - owners.size
        },
    })
    for (const row of journey.targets) if (row.supported) goal('journey', row.id, journeyDependencies(game.tables, row))
    for (const [id, rule] of achievements.rules)
        if (rule.supported) {
            const inputs = rule.conditionProgram.leaves.map((leaf) => conditionDependencies(game.tables, leaf))
            goal('achievements', id, inputs.every(Boolean) ? inputs.flat() : null)
        }
    for (const row of active.rows) {
        const inputs = row.conditionProgram.leaves.map((leaf) =>
            conditionDependencies(game.tables, { ...leaf, taskType: row.taskType }),
        )
        goal('active', row.id, inputs.every(Boolean) ? inputs.flat() : null)
    }
    definitions.push(
        {
            id: 'inventory.shortcuts',
            reads: [{ source: 'player.sbag_infos.items', fields: ['itemnum', 'deadtime'] }],
            run(work, batch, { operation: c }) {
                if (pruneItemShortcuts(c.state, c.now)) {
                    requestStateWrite(c.state, 'itemShortcuts')
                    c.group('shortcuts', () => c.replace('CSProtoShortcutDataSync', shortcutSnapshot(c.state, c.now)))
                }
            },
        },
        {
            id: 'home.shortcuts',
            reads: [{ source: 'home', fields: ['autoCropShortcutIds', 'shortcuts'] }],
            run(work, batch, { operation: c }) {
                c.group('home', () => c.replace('CSProtoHomeSync', homePayload(c.tables, c.state)))
            },
        },
        {
            id: 'battle-pass.tasks',
            reads: [
                stateRead('battlePass', (row) => {
                    const before = row.before?.value,
                        after = row.after?.value
                    if (before?.activeKey !== after?.activeKey) return true
                    const a = before?.seasons?.[before?.activeKey],
                        b = after?.seasons?.[after?.activeKey]
                    return ['taskRevision', 'level', 'exp', 'curr_week_exp', 'pay_state'].some(
                        (field) => a?.[field] !== b?.[field],
                    )
                }),
                stateRead('battlePassResources'),
                stateRead('dailyActive', (row) =>
                    ['day', 'week'].some(
                        (name) => row.before?.value?.[name]?.active !== row.after?.value?.[name]?.active,
                    ),
                ),
            ],
            run(work, batch, { operation: c }) {
                c.pending.set('battlePass', new Set([1]))
            },
        },
        {
            id: 'task.values',
            reads: [
                { source: 'ornaments', fields: ['lv', 'grade', 'quality'] },
                { source: 'player.sbag_infos.items', fields: ['itemnum'] },
                stateRead('ornamentEnhanceProgress'),
                { source: 'worldObjects' },
            ],
            run(work, batch, { operation: c }) {
                c.stats.observers.tasks = (c.stats.observers.tasks ?? 0) + 1
                const rows = refreshTaskProgress(c.tables, c.state).filter(
                    (task) =>
                        taskVisibleAtLevel(c.tables, c.state, task) &&
                        task.task_id !== c.state.pendingTaskStorySync?.task_id,
                )
                if (rows.length) c.push('CSProtoTaskSync', { tasks: rows })
            },
        },
        {
            id: 'journey.fact-inputs',
            reads: [
                'tasks',
                'taskRecords',
                'taskEvents',
                'taskEpochs',
                'reputations',
                'systemUnlockProgress',
                'entrust',
            ]
                .map((key) => stateRead(key))
                .concat([
                    { source: 'tasks' },
                    stateRead('player.basic_info', (row) => row.before?.value?.lv !== row.after?.value?.lv),
                ]),
            run(work, batch, { operation: c }) {
                c.projections.set('journey.facts', undefined)
            },
        },
    )
    return { index: new RequestEffects(definitions), unresolved }
}
export function createEquipmentCommand(game) {
    const { index, unresolved } = prepareEquipmentRules(game)
    const program = {
        unresolved,
        repository: { open: (owner, context) => context.preparedSnapshot },
        effects: {
            flush(work, options) {
                const c = options.context.operation
                for (let pass = 0; pass < 16; pass++) {
                    flushRequestWrites(c.state)
                    index.flush(work, options)
                    if (!c.pending.size && !c.dirtyJourney && !c.achievementChanges.size) {
                        if (flushRequestWrites(c.state)) continue
                        return
                    }
                    const pending = c.pending
                    c.pending = new Map()
                    for (const [scope, ids] of pending) {
                        c.stats.observers[scope] = (c.stats.observers[scope] ?? 0) + ids.size
                        if (scope === 'journey') {
                            if (
                                observeRows(c.state, 'journey', 'targets', () =>
                                    observeJourney(c.tables, c.state, ids, c.now),
                                ).length
                            )
                                c.dirtyJourney = true
                        } else if (scope === 'achievements') notifyAchievementSelection(c, ids)
                        else if (scope === 'active')
                            c.group('active', () => {
                                if (notifyActive(c)) requestStateWrite(c.state, 'dailyActive')
                            })
                        else if (scope === 'battlePass')
                            c.group('battlePass', () => {
                                if (notifyChangedBattlePassTasks(c)) requestStateWrite(c.state, 'battlePass')
                            })
                    }
                    if (c.dirtyJourney) {
                        c.dirtyJourney = false
                        c.group('journey', () => c.replace('SCProtoJourneySync', selectedJourneySnapshot(c)))
                        requestHeaderWrite(c.state, 'journey')
                    }
                    if (c.achievementChanges.size) {
                        const changed = [...c.achievementChanges],
                            finished = [...c.newAchievements]
                        c.achievementChanges.clear()
                        c.newAchievements.clear()
                        c.group('achievements', () => publishSelectedAchievements(c, changed, finished))
                    }
                }
                throw Error('Equipment condition effects did not stabilize')
            },
        },
        project(view, result, { operation: c, entry, frame }) {
            const player = {},
                items = view.rows.filter((row) => row.source === 'player.sbag_infos.items').map((row) => row.after)
            if (items.length) player.sbag_infos = { items }
            for (const field of ['basic_info', 'attr_infos']) {
                const row = view.rows.find((row) => row.source === '@state' && row.key === 'player.' + field)
                if (row) player[field] = row.after.value
            }
            const packets = Object.keys(player).length ? [game.packet('CSProtoSyncPlayerData', player, {}, c.plan)] : []
            for (const key of order) packets.push(...(c.before.get(key) ?? []))
            if (c.before.has('journey')) insertJourneyUnlock(game, packets, c.priorJourney, c.state)
            if (entry.rsp)
                packets.push(game.packet(entry.id, result || {}, { seq: frame.seq, pushSeq: frame.pushSeq }, c.plan))
            packets.push(...c.after)
            c.stats.rows = view.rows.length
            const output = game.syncOptimization ? c.plan.finish(packets, entry.name) : packets
            for (const packet of output) void packet.payload
            c.projections.stats = c.stats
            return c.projections.finish(output, true)
        },
    }
    return program
}

export function tryEquipmentCommand(game, session, entry, frame, request, handler, policy, now, ms, isCurrent) {
    if (policy?.kernel !== 'equipment' || !session.entered || game.store.commitHook || game.store.activeFlush) return
    const observed = session.requestObservation
    if (
        !observed ||
        observed.tables !== game.tables ||
        observed.token !== game.store.readCacheToken(session.id) ||
        !session.requestProjections?.has('journey.facts')
    )
        return
    const snapshot = game.store.openRequest(String(session.id), { messageId: entry.id, acceptedState: true }),
        base = snapshot.base()
    const quiet = ordinaryRequestQuiet(game, session, base, observed.now, now, ms, { handlesShortcuts: true })
    if (
        base.sharedTeamRun ||
        base.trialGroup ||
        base.abyssRun ||
        base.cultTrial ||
        base.combat?.npcDuel ||
        base.battleHpUnitsVersion !== 1 ||
        base.inventoryVersion !== 1 ||
        !quiet
    )
        return
    const draft = queryDraft(base, true, true),
        state = forkAchievementSources(base, draft.state, true),
        projections = new RequestProjections(game, session, now),
        before = new Map(),
        after = [],
        plan = new SyncPlan(game.protocol, session, { deferAll: true })
    let channel = 'equipment'
    const c = {
        id: session.id,
        state,
        tables: game.tables,
        now,
        arena_now_ms: ms,
        randomInt: game.rng,
        combatSessionId: session.token,
        deferEquipmentSync: true,
        priorJourney: journeyVisibility(base),
        before,
        after,
        plan,
        projections,
        pending: new Map(),
        achievementChanges: new Set(),
        newAchievements: new Set(),
        achievementDeadlines: new Map(),
        stats: { path: 'equipment', heroes: 0, pets: 0, observers: {} },
        group(name, action) {
            const old = channel
            channel = name
            try {
                return action()
            } finally {
                channel = old
            }
        },
        pushBefore(name, value) {
            let packets = before.get(channel)
            if (!packets) before.set(channel, (packets = []))
            packets.push(game.packet(name, value, {}, plan))
        },
        push(name, value) {
            after.push(game.packet(name, value, {}, plan))
        },
        replace(name, value) {
            const id = game.protocol.byName.get(name).id,
                packets = before.get(channel) ?? []
            const packet = game.packet(name, value, {}, plan),
                at = packets.findIndex((item) => item.id === id)
            if (at < 0) packets.push(packet)
            else packets[at] = packet
            before.set(channel, packets)
        },
        projectAchievementChanges(ids, finished) {
            for (const id of ids) c.achievementChanges.add(id)
            for (const id of finished) c.newAchievements.add(id)
        },
        stageProjection: (key, value) => projections.set(key, value),
        readProjection: (key) => projections.get(key),
    }
    const program = (game.equipmentCommand ??= createEquipmentCommand(game))
    return game.requests.execute(
        session.id,
        (work) => {
            c.requestWork = work
            bindRequestWrites(state, work, snapshot.header)
            if (quiet.idleClock) {
                const home = work.get('home', 'head')
                work.patch('home', 'head', { productionWork: { ...home.productionWork, settledAt: quiet.idleClock } })
                state.home.productionWork.settledAt = quiet.idleClock
            }
            return invokeResourceHandler(handler, c, request)
        },
        {
            program,
            operation: c,
            entry,
            frame,
            isCurrent,
            preparedSnapshot: snapshot,
            messageId: entry.id,
            asyncCommit: !!isCurrent,
            // What this command leaves is the next request's starting point.
            acceptedState: () => draft.projection(true),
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
