import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, taskUnlocked, isDevelopmentTask } from '../src/tasks.js'

test('current world-chat acceptall uses public task eligibility, preserves main/completed tasks and never accepts an active task twice', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        graphs = new TaskGraphs(tables),
        taskId = 202005,
        graph = graphs.get(taskId)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-acceptall-current-')),
        filename = path.join(dir, 'private.sqlite')
    let store = new Store(filename),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 }),
        seq = 1
    const call = (name, r = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, r) })
    }
    const chat = (text) =>
        call('AddChat', { target: { chat_type: 2 }, type: 0, msg: Buffer.from(text).toString('base64') })
    const state = () => store.load(session.id).state
    const mainIds = (s) =>
        s.tasks
            .filter((t) => tables.find('task', t.task_id)?.type === 1)
            .map((t) => t.task_id)
            .sort((a, b) => a - b)
    try {
        call('EnterGame', { open_id: 'gm-current-task-bulk' })
        const done = new Set(),
            levels = []
        const visit = (id) => {
            if (done.has(id)) return
            done.add(id)
            const row = tables.find('task', id)
            assert(row)
            for (const part of row.unlockcondition.split('|').filter(Boolean)) {
                const [kind, param] = part.split('#').map(Number)
                if ([2007, 12045].includes(kind)) visit(param)
                if (kind === 2004) levels.push(param)
            }
        }
        for (const part of graph.config.unlockcondition.split('|').filter(Boolean)) {
            const [kind, param] = part.split('#').map(Number)
            if ([2007, 12045].includes(kind)) visit(param)
        }
        const entry = graph.requirements.find((r) => r.conditionId === 2507).__type_TaskConditionBaseData
            .__type_TaskCondStoryOpenTaskData
        assert.equal(graph.config.type, 2)
        assert.equal(entry.isNowCreate, true, 'the selected current task admits its dynamic NPC in the matching scene')
        store.transact(session.id, 0, (s) => {
            // Independent completed-prerequisite save qualification. This is
            // not a replay or validation of the prerequisite main chapters.
            s.tasks = []
            s.taskRecords = [...new Set([...done, 202007])].map((task_id) => ({ task_id, count: 1, time: 1 }))
            s.player.basic_info.lv = Math.max(50, ...levels)
            s.world.map_id = entry.npcData.sceneId
            s.world.pos = { x: 0, y: 0, z: 0 }
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            delete s.pendingCharacterTask
        })
        chat('/help') // Settle ordinary automatic acceptance before measuring GM additions.
        const before = structuredClone(state()),
            active = new Set(before.tasks.map((t) => t.task_id)),
            finished = new Set(before.taskRecords.filter((t) => t.count > 0).map((t) => t.task_id)),
            oracle = structuredClone(before)
        const expected = tables
            .get('task')
            .filter(
                (c) =>
                    c.type !== 1 &&
                    !active.has(c.id) &&
                    !finished.has(c.id) &&
                    !isDevelopmentTask(c) &&
                    taskUnlocked(graphs.get(c.id), oracle, {
                        tables,
                        accepting: true,
                        activityCatalog: game.activities,
                        now: game.clock(),
                    }),
            )
            .map((c) => c.id)
            .sort((a, b) => a - b)
        assert.deepEqual(oracle, before, 'eligibility probing does not accept a task or change saved state')
        assert(expected.includes(taskId), 'the real202005 qualification must exercise a positive bulk addition')
        const packets = chat('/acceptall'),
            after = state(),
            added = after.tasks
                .filter((t) => !active.has(t.task_id))
                .map((t) => t.task_id)
                .sort((a, b) => a - b)
        assert.deepEqual(added, expected, 'all and only public eligible unfinished non-main tasks are accepted')
        for (const row of game.activities.rows)
            if (added.includes(row.guideTaskId))
                assert(
                    game.activities.active(row, before, game.clock()),
                    'guide requires the activity even for bulk admission',
                )
        assert.deepEqual(mainIds(after), mainIds(before))
        assert.deepEqual(after.taskRecords, before.taskRecords)
        assert.deepEqual(after.player.sbag_infos, before.player.sbag_infos, 'acceptance does not grant task rewards')
        assert(!added.includes(202007), 'completed current side task is excluded')
        assert.equal(after.tasks.length, new Set(after.tasks.map((t) => t.task_id)).size)
        const syncId = protocol.byName.get('CSProtoTaskSync').id,
            published = new Set(
                packets
                    .filter((p) => p.id === syncId)
                    .flatMap((p) => protocol.decode(protocol.byId.get(syncId).rsp, p.payload).new_task_ids ?? []),
            )
        for (const id of after.pendingTaskStorySync?.extra?.new_task_ids ?? []) published.add(id)
        for (const id of added) {
            assert.notEqual(tables.find('task', id).type, 1)
            assert(!isDevelopmentTask(tables.find('task', id)))
            assert(published.has(id), 'new task is synchronized or retained in its existing story barrier')
        }
        const saved = after.tasks.find((t) => t.task_id === taskId)
        assert.equal(saved.start_time, 1800000000)
        assert(saved.nodes.every((n) => graph.nodes.has(n.node_id)))
        const epochs = structuredClone(after.taskEpochs),
            ids = after.tasks.map((t) => t.task_id).sort((a, b) => a - b)
        chat('/acceptall')
        chat('/acceptall dev')
        assert.deepEqual(
            state()
                .tasks.map((t) => t.task_id)
                .sort((a, b) => a - b),
            ids,
        )
        assert.deepEqual(state().taskEpochs, epochs, 'already active tasks retain their exact instance epoch')
        assert.deepEqual(state().taskRecords, before.taskRecords)
        store.close()
        store = new Store(filename)
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 })
        session = {}
        call('EnterGame', { open_id: 'gm-current-task-bulk' })
        assert(state().tasks.some((t) => t.task_id === taskId))
        assert.equal(state().taskEpochs[taskId], epochs[taskId])
        chat('/acceptall')
        assert.equal(state().tasks.filter((t) => t.task_id === taskId).length, 1)
        assert.equal(state().taskEpochs[taskId], epochs[taskId])
    } finally {
        store.close()
        assert(
            path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep) &&
                path.basename(dir).startsWith('gm-acceptall-current-'),
        )
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
