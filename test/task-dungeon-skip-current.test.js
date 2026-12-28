import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode, nodeConditions } from '../src/tasks.js'
import { storyCampaignConfig } from '../src/story-campaign.js'
import { putWorld, worldView } from '../src/world-object-draft.js'
import { skipTaskDungeon, taskDungeonSkipTreasureGroups } from '../src/task-dungeon-skip.js'
import { committedPlayer } from './helpers/committed-player.js'
import { ErrorCode } from '../src/error-codes.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'

test('skip treasure groups preserve task headers and composite boundaries, validating current chains and rejecting foreign headers', () => {
    const tables = new Tables(configuration().tables)
    const mappings = tables.get('dungeon_task').filter((row) => row.isSkip === 1)
    const groups = mappings.flatMap((row) =>
        taskDungeonSkipTreasureGroups(tables, row.dungeonId, row.taskIds.split('|').map(Number)),
    )
    assert.deepEqual(
        groups.map((row) => [row.cityId, row.taskId, row.ids.length]),
        [
            [6224, 104005, 7],
            [6228, 104010, 6],
            [6231, 500012, 3],
            [6232, 500014, 6],
            [6233, 500016, 7],
        ],
    )
    for (const group of groups) {
        assert(tables.find('task', group.taskId))
        assert(!group.ids.includes(group.taskId))
        assert(!tables.find('worldmap_' + group.cityId, group.taskId))
        assert(group.ids.every((id) => tables.find('worldmap_' + group.cityId, id)))
    }
    const source = tables.get('dungeon_task_skip').find((row) => row.cityId === 6231)
    const fixture = (treasureIds) => ({ get: () => [{ ...source, treasureIds }] })
    assert.deepEqual(
        taskDungeonSkipTreasureGroups(fixture('500012#3800062|500011#3800063#3800064'), 10068, [500011, 500012]),
        [
            { cityId: 6231, taskId: 500012, ids: [3800062] },
            { cityId: 6231, taskId: 500011, ids: [3800063, 3800064] },
        ],
    )
    for (const text of ['104005#3800062', '500012', '500012#0', '500012#3800062|'])
        assert.throws(() => taskDungeonSkipTreasureGroups(fixture(text), 10068, [500011, 500012]), {
            code: ErrorCode.GameConfig,
        })
})

test('9886 skips only the admitted task dungeon and pays each remaining task and explicit unclaimed chest once', () => {
    const f = petModelFixture('task-dungeon-skip-current'),
        dungeon = f.tables.find('dungeon', 10068),
        route = storyCampaignConfig(f.tables, dungeon.groupId, dungeon.dungeonGroupOrder),
        graphs = new TaskGraphs(f.tables),
        parent = graphs.get(107016),
        firstScene = route.scenes[0].scene.id,
        skipRow = f.tables.get('dungeon_task_skip').find((row) => row.cityId === firstScene),
        alreadyClaimed = Number(skipRow.treasureIds.split('#')[1]),
        encode = f.protocol.encode.bind(f.protocol),
        request = { dungeon_id: dungeon.id }
    try {
        f.store.transact(f.session.id, 0, (s) => {
            // Real parent-node admission, not a complete preceding chapter replay.
            s.player.basic_info.lv = Math.max(s.player.basic_info.lv, Number(dungeon.unlockCondition.split('#')[1]))
            const condition = nodeConditions(parent.nodes.get(26))[0],
                point = f.tables.find('world_borthpos', condition.__type_TaskConditionBaseData.mapData.birthId)
            Object.assign(s.world, f.tables.position(point))
            s.tasks = [
                {
                    task_id: 107016,
                    nodes: [{ ...makeNode(parent, 26, s), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1799999990,
                },
            ]
            s.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1 && row.id !== 107016)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
        })
        assert.throws(() => f.call('OneKeySkipDungeonTask', request), /No matching active/)
        f.call('CampaignCreate', { group_id: dungeon.groupId, difficulty: dungeon.dungeonGroupOrder })
        assert.equal(f.state().storyCampaign.dungeon_id, dungeon.id)
        f.store.transact(f.session.id, 0, (s) => {
            putWorld(s, `${firstScene}:${alreadyClaimed}`, {
                obj_id: alreadyClaimed,
                complete: true,
                claims: { complete: true, 'drop:0': true },
                state_data: { complete: true, step: 1 },
            })
        })
        const checkpoint = structuredClone(f.state()),
            originalBox = structuredClone(worldView(checkpoint)[`${firstScene}:${alreadyClaimed}`])
        assert.throws(() => f.call('OneKeySkipDungeonTask', { dungeon_id: 10031 }), /does not match/)
        assert.deepEqual(f.state(), checkpoint)
        f.protocol.encode = (type, data) => {
            if (type === f.protocol.byName.get('CSProtoCampaignInfoSync').rsp) throw Error('skip-exit-codec')
            return encode(type, data)
        }
        assert.throws(() => f.call('OneKeySkipDungeonTask', request), /skip-exit-codec/)
        assert.deepEqual(f.state(), checkpoint, 'rewards, records and chest flags roll back together')
        f.protocol.encode = encode
        const frames = f.call('OneKeySkipDungeonTask', request),
            after = f.state(),
            clear = after.storyCampaignClears[dungeon.id],
            receipt = clear.skip_receipts[String(checkpoint.storyCampaign.instance_id)]
        assert(frames.some((frame) => frame.id === 9886))
        assert.equal(after.storyCampaign, undefined)
        assert.equal(after.world.map_id, checkpoint.storyCampaign.return_world.map_id)
        assert(receipt.rewards.length > 0)
        assert(!receipt.claimed_chests.includes(`${firstScene}:${alreadyClaimed}`))
        assert.equal(receipt.claimed_chests.length, 15, 'all16 configured boxes except the already claimed one settle')
        assert.deepEqual(receipt.pending, [], 'task headers are not unresolved chests')
        const groups = taskDungeonSkipTreasureGroups(f.tables, dungeon.id, route.taskIds)
        for (const group of groups) {
            assert(!receipt.claimed_chests.includes(`${group.cityId}:${group.taskId}`))
            assert.equal(worldView(after)[`${group.cityId}:${group.taskId}`], undefined)
            for (const id of group.ids) {
                const key = `${group.cityId}:${id}`
                if (key === `${firstScene}:${alreadyClaimed}`) continue
                assert(receipt.claimed_chests.includes(key))
                assert.equal(worldView(after)[key].claims.dungeon_skip.task_id, group.taskId)
            }
        }
        assert.deepEqual(worldView(after)[`${firstScene}:${alreadyClaimed}`], originalBox)
        for (const id of route.taskIds) {
            assert(!after.tasks.some((task) => task.task_id === id))
            assert.equal(after.taskRecords.find((record) => record.task_id === id).count, 1)
        }
        assert.deepEqual(after.petDefeatProgress, checkpoint.petDefeatProgress)
        assert.deepEqual(after.playableFinishes, checkpoint.playableFinishes)
        const parentTask = after.tasks.find((task) => task.task_id === 107016)
        assert.equal(parentTask.nodes.find((node) => node.node_id === 26).node_values[0], 1)
        const beforeRetry = structuredClone(after)
        const detached = structuredClone(after)
        skipTaskDungeon({ state: detached, tables: f.tables }, request, {
            credit() {
                throw Error('retry credited a clear')
            },
            exit() {
                throw Error('retry attempted another exit')
            },
        })
        assert.deepEqual(detached, beforeRetry, 'the skip handler itself is a strict no-op on retry')
        f.call('OneKeySkipDungeonTask', request)
        f.call('TaskFinish', { u32: route.taskIds[0] })
        const old = graphs.get(route.taskIds[0])
        f.call('TaskClientBefore', { task_id: old.config.id, node_id: old.start })
        f.call('TaskClientAfter', { task_id: old.config.id, node_id: old.start })
        // Ordinary Game maintenance may discover newly available activities;
        // the completion economy and all authoritative skip receipts stay exact.
        assert.deepEqual(f.state().player, beforeRetry.player)
        assert.deepEqual(f.state().taskRecords, beforeRetry.taskRecords)
        assert.deepEqual(f.state().taskFinishReceipts, beforeRetry.taskFinishReceipts)
        assert.deepEqual(f.state().storyCampaignClears, beforeRetry.storyCampaignClears)
        assert.deepEqual(worldView(f.state()), worldView(beforeRetry))
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().storyCampaignClears[dungeon.id].skip_receipts, clear.skip_receipts)
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.storyCampaignClears[dungeon.id].skip_receipts,
            clear.skip_receipts,
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})

test('normal TaskFinish retains end-node validation and exactly-once rewards after sharing the completion ledger', () => {
    const f = petModelFixture('normal-task-finish-after-skip'),
        graph = new TaskGraphs(f.tables).get(203003)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = [
                {
                    task_id: graph.config.id,
                    nodes: [makeNode(graph, graph.start, s)],
                    finish_nodes: [],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1,
                },
            ]
            s.taskEpochs[graph.config.id] = 7
        })
        assert.throws(() => f.call('TaskFinish', { u32: graph.config.id }), /acknowledged end node/)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks[0].nodes = [makeNode(graph, graph.end, s)]
        })
        f.call('TaskFinish', { u32: graph.config.id })
        const after = structuredClone(f.state())
        assert.equal(after.taskRecords.find((record) => record.task_id === graph.config.id).count, 1)
        const packets = f.call('TaskFinish', { u32: graph.config.id }),
            reply = packets.find((packet) => packet.id === f.protocol.byName.get('CSProtoTaskFinish').id)
        assert.deepEqual(f.protocol.decode(f.protocol.byName.get('CSProtoTaskFinish').rsp, reply.payload).rewards, [])
        assert.deepEqual(f.state().player, after.player)
        assert.deepEqual(f.state().taskRecords, after.taskRecords)
        assert.deepEqual(f.state().taskFinishReceipts, after.taskFinishReceipts)
    } finally {
        f.store.close()
    }
})
