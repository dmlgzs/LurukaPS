import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'
import rules from '../configs/battle-config/story-kill-rules.json' with { type: 'json' }
import fsms from '../configs/current-battle-fsm-trials.json' with { type: 'json' }

test('current story-kill source keeps real task scope and refuses a removed story definition even when its historical played flag exists', () => {
    const f = petModelFixture('story-kill-current-source'),
        boss = ((4n << 56n) | 107016016n).toString(),
        request = () => f.call('StoryKill', { guid: [boss] }),
        find = f.tables.find.bind(f.tables)
    let unavailable = false
    try {
        const binding = rules.profiles.find((row) => row.battleFsmType === 40007601)
        assert.equal(rules.origin, 'CURRENT_CLIENT_STATIC')
        assert.equal(binding.sourcePath, fsms.fsms.find((row) => row.id === binding.battleFsmType).path)
        assert.equal(binding.sourceSha256, fsms.fsms.find((row) => row.id === binding.battleFsmType).assetSha256)
        assert.equal(binding.sourceGraphSha256, fsms.fsms.find((row) => row.id === binding.battleFsmType).graphSha256)
        f.store.transact(f.session.id, 0, (s) => {
            // Actual current107016/13 checkpoint, no full-story replay.
            s.world.map_id = 100
            s.player.basic_info.lv = 20
            s.taskEpochs[107016] = 1
            s.tasks = [
                {
                    task_id: 107016,
                    nodes: [{ ...makeNode(new TaskGraphs(f.tables).get(107016), 13, s), client_before: true }],
                    finish_nodes: [1, 3, 4, 5, 8, 9, 10, 11, 12],
                    reward_nodes: [],
                    start_time: 1791222639,
                },
            ]
            s.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1 && row.id !== 107016)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
        })
        f.call('SetStoryId', { story_id: 101230, story_type: 3, is_skip: true })
        const before = structuredClone(f.state())
        f.tables.find = (name, id) =>
            unavailable && name === 'story' && Number(id) === 101230 ? undefined : find(name, id)
        unavailable = true
        assert.throws(request, (e) => e.code === ErrorCode.StoryConfNotExist)
        assert.deepEqual(f.state(), before, 'old played flag must not authorize an absent current story')
        unavailable = false
        const packet = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoObjBattleInfoSync') throw Error('current-story-kill-codec')
                return packet.call(this, name, ...args)
            }
            assert.throws(request, /current-story-kill-codec/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.game.packet = packet
        }
        request()
        assert.equal(f.state().combat.entities[boss].hp, 0)
        assert.deepEqual(f.state().storyKillReceipts['100:' + boss].story_ids, [101230])
        const progress = () => f.state().tasks.find((row) => row.task_id === 107016).nodes[0].node_values[0]
        assert.equal(progress(), 1)
        request()
        assert.equal(progress(), 1, 'duplicate packet does not add another kill')
    } finally {
        f.tables.find = find
        f.store.close()
    }
})
