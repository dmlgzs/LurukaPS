import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'
import { endStoryCampaignScene } from '../src/handlers/story-campaign.js'

test('9001 imported story and teaching instances retain only supported display fields without awarding clears', (t) => {
    const f = petModelFixture('instance-display')
    t.after(() => f.store.close())
    const { protocol, tables, game } = f
    const packets = f.entryPackets.filter((p) => p.id !== 9001 && p.id !== 11001)
    const item = (ins_id, success_time = '0') => ({ ins_id, success_time })
    packets.push(
        game.packet(9001, {
            infos: [item(905), item(10010), item(5011, '112'), item(5019, '46'), item(10031, '9'), item(32210)],
        }),
        game.packet(11001, { u32s: [308, 323] }),
        game.packet(9001, { infos: [item(5011, '97'), item(5026, '76'), { ...item(10071), first_reward: true }] }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, packets).join('\n'))
    const { state } = captureState({ tables, game, capture, openId: 'imported-history', now: game.clock() })
    assert.deepEqual(state.storyInstanceSeconds, { 905: '0', 10010: '0', 5011: '97', 5026: '76' })
    assert.deepEqual(state.teachingRecords, [308, 323])
    assert(!state.storyCampaignClears?.[905])
    f.store.transact(f.session.id, 0, (s) => {
        s.storyInstanceSeconds = state.storyInstanceSeconds
        s.teachingRecords = state.teachingRecords
    })
    const login = f.call('EnterGame', { open_id: f.name }, {})
    const infos = protocol.decode(protocol.byId.get(9001).rsp, login.find((p) => p.id === 9001).payload).infos
    assert.deepEqual(
        infos.map((x) => [x.ins_id, x.success_time]),
        [
            [905, '0'],
            [5011, '97'],
            [5026, '76'],
            [10010, '0'],
        ],
    )
    assert(infos.every((x) => !x.ins_star && !x.auto_afk_unlocked && !x.first_reward))
    assert(!f.state().storyCampaignClears?.[905])
})

test('9001 story victory publishes an untimed result before 9505 and late confirmation never pays twice', (t) => {
    const f = petModelFixture('story-zero-time')
    t.after(() => f.store.close())
    const state = structuredClone(f.state()),
        sent = []
    state.world.map_id = 6242
    state.tasks = []
    state.taskRecords = [{ task_id: 900002, count: 1 }]
    state.storyCampaign = {
        instance_id: 3,
        dungeon_id: 10082,
        task_ids: [900002],
        scenes: [6242],
        completed_scenes: [6242],
        map_id: 6242,
        status: 2,
        start_time: 1797600078,
    }
    const c = {
        tables: f.tables,
        state,
        id: f.session.id,
        now: 1797600117,
        arena_now_ms: 1797600117000,
        pushBefore: (name, value) => sent.push([name, value]),
    }
    endStoryCampaignScene(c, { result: 3 })
    const ids = sent.map(([name]) => f.protocol.byName.get(name).id)
    assert.deepEqual(
        ids.filter((id) => id === 9001 || id === 9505),
        [9001, 9505],
    )
    const { infos } = sent[ids.indexOf(9001)][1]
    assert.deepEqual(
        infos.map((i) => [i.ins_id, i.success_time, i.ins_star]),
        [[10082, '0', 0]],
    )
    const scene = sent[ids.indexOf(9505)][1].scene_datas[0]
    assert.equal(scene.scene_status, 0)
    assert.deepEqual(scene.win_values, [0])
    assert.deepEqual(state.storyCampaign.completed_scenes, [6242])
    const victory = structuredClone(state)
    sent.length = 0
    endStoryCampaignScene({ ...c, now: c.now + 30 }, { result: 3 })
    assert.deepEqual(state, victory)
    assert.deepEqual(
        sent.map(([name]) => name),
        ['CSProtoCampaignInfoSync'],
    )
})
