import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { campaignStagePlan } from '../src/campaign-stage-plan.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { hasPetDraft } from '../src/roster-draft.js'
import {
    worldView,
    hasWorldDraft,
    forkWorldObjects,
    editWorld,
    putWorld,
    removeWorld,
    worldDelta,
    reinsertedWorldKeys,
} from '../src/world-object-draft.js'
import { committedPlayer } from './helpers/committed-player.js'

test('9133 advances a 6215 interaction without opening the roster or unrelated world rows', () => {
    const f = petModelFixture('campaign-6215-sparse-interaction')
    try {
        const map = 6215
        const plan = campaignStagePlan(f.tables, map)
        const target = plan[2][0].id
        assert.equal(target, 1500057)
        const key = map + ':' + target
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = map
            state.player.basic_info.lv = 30
            state.storyCampaign = {
                dungeon_id: 10023,
                group_id: 204,
                difficulty: 1,
                instance_id: 1,
                map_id: map,
                scenes: [map],
                completed_scenes: [],
                stage_conditions: true,
                stage_index: 2,
                victory_stage_count: plan.length,
                status: 2,
                start_time: 1800000000,
            }
            ensureStoryCampaignScene(f.tables, state, 1800000000)
            state.world.pos = { ...state.worldObjects[key].pos }
        })
        const original = f.game.handlers.get(9133)
        f.game.handlers.set(9133, (c, request) => {
            const before = [hasPetDraft(c.state), hasWorldDraft(c.state)]
            const reply = original(c, request)
            assert.deepEqual([hasPetDraft(c.state), hasWorldDraft(c.state)], before)
            assert.deepEqual(before, [true, true])
            return reply
        })
        const act = () =>
            f.call('WorldObjInteract', {
                objs: [{ obj: { obj_id: target, complete: true, state_data: { step: 1, complete: true } } }],
            })
        const frames = act()
        const sync = frames.find((p) => p.id === 9505)
        const data = f.protocol.decode(f.protocol.byId.get(sync.id).rsp, sync.payload)
        assert.equal(data.scene_datas[0].cur_step, 3)
        assert.deepEqual(data.scene_datas[0].objs, [])
        const objects = frames
            .filter((p) => p.id === 9103)
            .map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
            .find((m) => m.cmd === 47).map_info.objs
        assert(objects.find((o) => o.obj_id === target).complete)
        assert(objects.find((o) => o.obj_id === plan[3][0].id).active)
        assert.equal(f.state().storyCampaign.stage_index, 3)
        assert.equal(f.state().worldObjects[key].complete, true)
        assert(!act().some((p) => p.id === 9505))
    } finally {
        f.store.close()
    }
})

test('10705 final hit in current6215 advances the group without writing borrowed frozen world objects', () => {
    const f = petModelFixture('campaign-readonly-wave-current')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 100
            s.player.basic_info.lv = 30
            s.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            s.tasks = [
                {
                    task_id: 202025,
                    nodes: [{ ...makeNode(new TaskGraphs(f.tables).get(202025), 4, s), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    start_time: 1,
                },
            ]
        })
        f.call('CampaignCreate', { group_id: 204, difficulty: 1 })
        assert.equal(f.state().world.map_id, 6215)
        const plan = campaignStagePlan(f.tables, 6215),
            first = plan[0][0],
            next = plan[1][0]
        assert.equal(first.id, 1500000)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted in-progress first-wave checkpoint, not a full chapter.
            for (const enemy of Object.values(s.combat.entities).filter((actor) => actor.object_id === first.id)) {
                enemy.hp =
                    enemy.slot === 1 || enemy.uuid === ((3n << 56n) | (1n << 32n) | BigInt(first.id)).toString()
                        ? 304
                        : 0
                enemy.alive_state = enemy.hp ? 0 : 1
            }
        })
        f.store.flushPending()
        const target = Object.values(f.state().combat.entities).find(
                (actor) => actor.object_id === first.id && actor.hp > 0,
            ),
            attacker = f.state().player.heros_info.heros[0].guid,
            hit = (amount, index) => ({
                uint64_dic: [attacker, target.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -amount, dmg_inc_id: index } }],
                base_time: String(1800000000000 + index),
            }),
            id = f.protocol.byName.get('CSProtoBattleInfoReduce').id,
            handler = f.game.handlers.get(id)
        let borrowed
        f.game.handlers.set(id, (c, request) => {
            borrowed = worldView(c.state)[`6215:${next.id}`]
            assert(Object.isFrozen(borrowed), 'reproduce the live borrowed world-row boundary')
            return handler(c, request)
        })
        f.call('BattleInfoReduce', hit(1, 1))
        assert.equal(f.state().storyCampaign.stage_index ?? 0, 0)
        const before = structuredClone(f.state()),
            disk = committedPlayer(f.store, f.session.id),
            encode = f.protocol.encode,
            finalHit = hit(303, 169)
        f.protocol.encode = function (schema, value, ...args) {
            if (schema === f.protocol.byName.get('CSProtoWorldMapSync').rsp) throw Error('campaign-wave-sync-codec')
            return encode.call(this, schema, value, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', finalHit), /campaign-wave-sync-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
        f.call('BattleInfoReduce', finalHit)
        assert.equal(f.state().combat.entities[target.uuid].hp, 0)
        assert.equal(f.state().worldObjects[`6215:${first.id}`].complete, true)
        assert.equal(f.state().worldObjects[`6215:${next.id}`].active, true)
        assert.equal(f.state().storyCampaign.stage_index, 1)
        assert.equal(borrowed.active, false, 'the published snapshot itself remains unchanged')
        assert.deepEqual(f.state().worldObjects[`6215:${first.id}`].expand_data.battle_group.world_indexes, [])
        const settled = structuredClone(f.state().worldObjects)
        f.game.handlers.set(id, handler)
        f.call('BattleInfoReduce', finalHit)
        assert.equal(f.state().storyCampaign.stage_index, 1)
        assert.deepEqual(f.state().worldObjects, settled)
        f.store.flushPending()
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(saved.worldObjects[`6215:${first.id}`].complete, true)
        assert.equal(saved.worldObjects[`6215:${next.id}`].active, true)
    } finally {
        f.store.close()
    }
})

test('world writers isolate a borrowed frozen map and a subsequent mutable pending fork with sparse changed keys', () => {
    const original = Object.freeze({
            a: Object.freeze({ active: false, state_data: Object.freeze({ step: 0 }) }),
            b: Object.freeze({ active: true }),
            other: Object.freeze({ active: true }),
        }),
        base = { worldObjects: original },
        one = forkWorldObjects(base, { ...base })
    assert.equal(worldView(one), original, 'read-only damage does not clone the map')
    const row = editWorld(one, 'a')
    row.active = true
    row.state_data.step = 1
    assert.equal(original.a.active, false)
    assert.equal(original.a.state_data.step, 0)
    assert.equal(one.worldObjects.other, original.other)
    const two = forkWorldObjects(one, { ...one })
    assert.equal(worldView(two), one.worldObjects)
    editWorld(two, 'a').state_data.step = 2
    assert.equal(one.worldObjects.a.state_data.step, 1, 'a failed successor cannot mutate the pending generation')
    removeWorld(two, 'b')
    putWorld(two, 'b', { ...original.a })
    editWorld(two, 'b').state_data.step = 3
    assert.equal(original.a.state_data.step, 0)
    assert.equal(one.worldObjects.b, original.b)
    assert.equal(two.worldObjects.other, original.other)
    assert.deepEqual([...worldDelta(one.worldObjects, two.worldObjects)], ['a', 'b'])
    assert.deepEqual([...reinsertedWorldKeys(two.worldObjects)], ['b'])
})
