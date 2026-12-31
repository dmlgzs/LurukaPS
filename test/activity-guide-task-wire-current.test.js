import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { OpeningSettings } from '../src/opening-settings.js'
import { TaskGraphs, acceptAvailableSideTasks } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'
import { AdminTasks } from '../src/admin-tasks.js'

test('9500 cannot use a closed guide as an entry ticket and reopens with the original progress', () => {
    const f = petModelFixture('activity-guide-campaign')
    try {
        const { game, tables } = f
        const settings = new OpeningSettings(f.store.db, tables)
        const now = game.clock()
        f.store.transact(f.session.id, 0, (state) => {
            qualifyCurrentCombatWorld(tables, state)
            state.taskRecords.push(...[106013, 106015].map((task_id) => ({ task_id, count: 1, time: 1 })))
            state.player.basic_info.lv = 30
        })
        const client = {}
        const call = (name, r) => f.call(name, r, client)
        call('EnterGame', { open_id: f.name })
        call('ActivityConditionOpen', { u32: 60002 })
        const guide = () => f.state().tasks.find((t) => t.task_id === 900001)
        const initial = guide()
        const activity = tables.find('game_events', 60002)
        const group_id = tables.get('game_events_cul').find((row) => row.Id === activity.systemId).taskDungeon
        const create = () => call('CampaignCreate', { group_id, difficulty: 1 })
        settings.save('activity', 60002, { enabled: false, starts_at: 0, ends_at: 0, revision: 1 })
        game.refreshOpenings(client)
        const closed = f.state()
        assert.throws(create, { code: ErrorCode.ActivityTimeLimit })
        assert.deepEqual(f.state(), closed)
        settings.save('activity', 60002, null)
        game.refreshOpenings(client)
        assert.deepEqual(guide(), initial)
        create()
        assert.equal(f.state().storyCampaign.dungeon_id, 10082)
        assert.equal(f.state().world.map_id, 6242)
        assert.equal(f.state().tasks.filter((t) => t.task_id === 900002).length, 1)
        settings.save('activity', 60002, { enabled: false, starts_at: 0, ends_at: 0, revision: 1 })
        game.refreshOpenings(client)
        assert.equal(f.state().storyCampaign.status, 2)
        f.store.transact(client.id, 0, (state) => {
            state.storyCampaign.status = 4
            state.storyCampaign.end_time = now
        })
        const failed = f.state()
        const retry = () => call('CampaignRestart', {})
        assert.throws(retry, { code: ErrorCode.ActivityTimeLimit })
        assert.deepEqual(f.state(), failed)
        settings.save('activity', 60002, null)
        game.refreshOpenings(client)
        retry()
        assert.equal(f.state().storyCampaign.status, 2)
        assert.equal(f.state().storyCampaign.dungeon_id, 10082)
    } finally {
        f.store.close()
    }
})

test('9850 and acceptall require the open activity and its unlock before accepting a guide', () => {
    const f = petModelFixture('guide-admission')
    try {
        const { game, tables, protocol } = f
        const settings = new OpeningSettings(f.store.db, tables)
        let now = game.clock()
        game.clock = () => now
        settings.save('activity', 60002, { enabled: true, starts_at: now + 60, ends_at: now + 660, revision: 1 })
        f.store.transact(f.session.id, 0, (state) => {
            qualifyCurrentCombatWorld(tables, state)
            state.taskRecords.push({ task_id: 106015, count: 1, time: 1 })
            state.player.basic_info.lv = 30
        })
        const client = {}
        f.call('EnterGame', { open_id: f.name }, client)
        const accept = () => f.call('TaskAccept', { u32: 900001 }, client)
        const before = f.state()
        const panel = new AdminTasks({ game })
        assert.equal(panel.detail(before, 900001).unlocked, false)
        assert(!before.tasks.some((t) => t.task_id === 900001))
        assert.throws(accept, { code: ErrorCode.ActivityTimeLimit })
        assert.deepEqual(f.state(), before)
        const draft = structuredClone(before)
        const bulk = () =>
            acceptAvailableSideTasks(tables, draft, now, new TaskGraphs(tables), { activityCatalog: game.activities })
                .added
        assert(!bulk().includes(900001))
        now += 60
        assert.throws(accept, { code: ErrorCode.ActivityConditionNone })
        assert.deepEqual(f.state(), before)
        const finish = { task_id: 102035, count: 1, time: now }
        draft.taskRecords.push(finish)
        assert(bulk().includes(900001))
        f.store.transact(client.id, 0, (state) => state.taskRecords.push(finish))
        assert.equal(panel.detail(f.state(), 900001).unlocked, true)
        const sync = accept().find((p) => p.id === 9853)
        const guide = protocol.decode(protocol.byId.get(9853).rsp, sync.payload).tasks.find((t) => t.task_id === 900001)
        assert.deepEqual(guide.extern_params, [1, 60002, 0])
        assert.equal(f.state().tasks.filter((t) => t.task_id === 900001).length, 1)
    } finally {
        f.store.close()
    }
})

test('9853 hides a rescheduled guide, restores its trace on reopening and preserves the same attempt', () => {
    const f = petModelFixture('guide-reopen')
    try {
        const { game, tables, protocol } = f
        game.syncOptimization = true
        let now = game.clock(),
            client = {}
        game.clock = () => now
        const settings = new OpeningSettings(f.store.db, tables)
        const set = (start, end, enabled = true) =>
            settings.save('activity', 60002, { enabled, starts_at: start, ends_at: end, revision: 1 })
        set(now - 10, now + 600)
        f.store.transact(f.session.id, 0, (state) => {
            qualifyCurrentCombatWorld(tables, state)
            state.taskRecords.push(...[106013, 106015].map((task_id) => ({ task_id, count: 1, time: 1 })))
            state.player.basic_info.lv = 30
        })
        const call = (name, data) => f.call(name, data, client)
        const login = () => call('EnterGame', { open_id: f.name })
        const read = (packets) =>
            packets.filter((p) => p.id === 9853).map((p) => protocol.decode(protocol.byId.get(9853).rsp, p.payload))
        login()
        call('ActivityConditionOpen', { u32: 60002 })
        call('TaskClientTrace', { task_id: 900001, is_trace: true })
        const saved = () => f.state().tasks.find((task) => task.task_id === 900001)
        const before = saved()
        assert.equal(before.client_trace, true)
        const epoch = f.state().taskEpochs[900001]
        const hidden = (packets) => {
            const syncs = read(packets)
            assert(syncs.some((row) => row.del_tasks.includes(900001) && row.del_trace_list.includes(900001)))
            for (const row of syncs) {
                assert(!row.tasks.some((task) => task.task_id === 900001))
                assert(!row.trace_list.includes(900001))
                assert(!row.new_task_ids.includes(900001))
            }
            assert.deepEqual(saved(), before)
        }
        const restored = (packets, end) => {
            const row = read(packets).find((r) => r.tasks.some((t) => t.task_id === 900001))
            assert(row.trace_list.includes(900001))
            assert.equal(row.tasks.find((t) => t.task_id === 900001).final_time, end)
            assert.equal(f.state().taskEpochs[900001], epoch)
            assert.deepEqual(saved(), before)
        }
        const start = now + 60,
            end = now + 120
        set(start, end)
        hidden(game.refreshOpenings(client))
        client = {}
        hidden(login())
        now = start
        restored(game.refreshOpenings(client), end)
        now = end
        client = {}
        restored(login(), end)
        now++
        hidden(game.refreshOpenings(client))
        set(now - 1, now + 300)
        restored(game.refreshOpenings(client), now + 300)
        set(now - 1, now + 300, false)
        hidden(game.refreshOpenings(client))
    } finally {
        f.store.close()
    }
})

test('9853 guide tasks follow 10400 on unlock, node sync, reschedule and login without recording completion', () => {
    const f = petModelFixture('activity-guide-wire')
    try {
        const { game, protocol, tables } = f
        const now = game.clock(),
            settings = new OpeningSettings(f.store.db, tables)
        const window = (id, ends_at) =>
            settings.save('activity', id, { enabled: true, starts_at: now - 60, ends_at, revision: 1 })
        window(60002, now + 2222)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.taskRecords.push(...[106013, 106015].map((task_id) => ({ task_id, count: 1, time: 1 })))
            s.player.basic_info.lv = 30
        })
        const session = {}
        const login = (peer) => f.call('EnterGame', { open_id: f.name }, peer)
        const read = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
        function check(packets, id, expected) {
            const activity = packets.find((p) => p.id === 10400 && read(p).confs?.some((x) => x.activity_id === id))
            const taskId = tables.find('game_events', id).guideTaskId
            const taskFrame = packets.find((p) => p.id === 9853 && read(p).tasks?.some((x) => x.task_id === taskId))
            assert(taskFrame)
            const task = read(taskFrame).tasks.find((x) => x.task_id === taskId)
            assert.deepEqual(task.extern_params, [1, id, 0])
            if (expected === undefined) {
                assert(activity && packets.indexOf(activity) < packets.indexOf(taskFrame))
                expected = read(activity).confs.find((x) => x.activity_id === id).end_time
            }
            assert.equal(task.final_time, expected)
            const saved = f.state().tasks.find((x) => x.task_id === taskId)
            assert.equal(saved.final_time, undefined)
            assert.equal(saved.extern_params, undefined)
            return task
        }
        check(login(session), 30001)
        const open = f.call('ActivityConditionOpen', { u32: 60002 }, session)
        const task = check(open, 60002)
        assert.equal(task.final_time, now + 2222)
        assert.equal(task.task_id, 900001)
        const before = f.call('TaskClientBefore', { task_id: task.task_id, node_id: task.nodes[0].node_id }, session)
        assert.equal(check(before, 60002, now + 2222).nodes[0].client_before, true)
        window(60002, now + 3333)
        assert.equal(check(game.refreshOpenings(session), 60002).final_time, now + 3333)
        assert.equal(check(login({}), 60002).final_time, now + 3333)
    } finally {
        f.store.close()
    }
})

test('9853 never sends the server end-node receipt as a dungeon task expiry', () => {
    const f = petModelFixture('task-final-receipt')
    try {
        const id = 900002,
            graph = new TaskGraphs(f.tables).get(id)
        const task = { task_id: id, nodes: [{ node_id: graph.end }], final_time: f.game.clock() }
        const packet = f.game.packet('CSProtoTaskSync', { tasks: [task] })
        const [wire] = f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload).tasks
        assert.equal(wire.final_time, undefined)
        assert.deepEqual(wire.extern_params, [])
        assert.equal(task.final_time, f.game.clock())
    } finally {
        f.store.close()
    }
})
