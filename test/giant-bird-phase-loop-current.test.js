import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('current giant-bird phase-story completion stops only its held loop, preserves HP and tasks, and rolls back failed output', () => {
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (name, r = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, r) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        boss = ((3n << 56n) | 600001n).toString(),
        request = { story_id: 101265, story_type: 2, is_skip: true, tag: 0 }
    try {
        call('EnterGame', { open_id: 'giant-bird-phase-loop' })
        store.transact(session.id, 0, (s) => {
            // Prepared current battle leaf, not full-story or AI-engine replay.
            s.tasks = []
            const graph = new TaskGraphs(tables).get(500018),
                task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 2, s)]
            task.nodes[0].client_before = true
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 620701)))
            s.storyCampaign = {
                dungeon_id: 10071,
                group_id: 219,
                difficulty: 1,
                instance_id: 1,
                scenes: [6207],
                map_id: 6207,
                completed_scenes: [],
                task_ids: [500018],
                status: 2,
                stage_conditions: false,
                stage_index: 0,
                start_time: 1800000000,
                initialized_scene: 6207,
                task_context_loaded_map: 6207,
            }
            delete s.combat
            ensureStoryCampaignScene(tables, s, 1800000000)
            s.combat.entities[boss].hp = 28
        })
        call('WorldPointAck')
        call('SkillStart', {
            unit_id: boss,
            skill: { skill_id: 400064407, begin_time: '1800000000000' },
            op_time: '1800000000000',
        })
        assert.equal(state().combat.skills[boss].skill.skill_id, 400064407)
        const unrelated = call('SetStoryId', { ...request, story_id: 101264 })
        assert(!unrelated.some((p) => p.id === 11103))
        const before = state(),
            encode = protocol.encode.bind(protocol)
        protocol.encode = (type, value) => {
            if (type === protocol.byId.get(11103).rsp) throw Error('phase-stop-codec-failure')
            return encode(type, value)
        }
        assert.throws(() => call('SetStoryId', request), /phase-stop-codec-failure/)
        assert.deepEqual(state(), before)
        protocol.encode = encode
        const packets = call('SetStoryId', request),
            stop = packets.find((p) => p.id === 11103)
        assert(stop, 'native stop notification is required after the current phase story')
        assert.equal(protocol.decode(protocol.byId.get(11103).rsp, stop.payload).unit_id, boss)
        assert.equal(protocol.decode(protocol.byId.get(11103).rsp, stop.payload).skill_id, 400064407)
        assert(packets.findIndex((p) => p.id === 6060) < packets.findIndex((p) => p.id === 11103))
        assert.equal(state().combat.skills[boss], undefined)
        assert.equal(state().combat.entities[boss].hp, 28)
        assert.equal(state().combat.entities[boss].alive_state, 0)
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().player, before.player)
        assert.deepEqual(state().storyKillReceipts, before.storyKillReceipts)
        assert.equal(Object.keys(state().combat.phaseLoopExits).length, 1)
        assert(!call('SetStoryId', request).some((p) => p.id === 11103), 'duplicate completion must not resend a stop')
        call('SkillStart', { unit_id: boss, skill: { skill_id: 400064211 }, op_time: '1800000000001' })
        assert(!call('SetStoryId', request).some((p) => p.id === 11103), 'later phase skill must not be stopped')
        assert.equal(state().combat.skills[boss].skill.skill_id, 400064211)
    } finally {
        store.close()
    }
})
