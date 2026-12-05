import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'

test('current story AI hero resolves its already-issued scene identity before PlayableStart without opening gameplay', () => {
    const f = petModelFixture('ai-hero-prestart-current')
    let seq = 1000
    const call = (name, r = {}) => {
        const e = f.protocol.byName.get(name) ?? f.protocol.byName.get('CSProto' + name)
        return f.game.dispatch(f.session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? f.protocol.encode(e.req, r) : Buffer.alloc(0),
        })
    }
    const state = () => f.state(),
        decode = (id, packets) =>
            f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            delete s.pendingTaskScene
            delete s.storyCampaign
            const graph = new TaskGraphs(f.tables).get(102025),
                task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 11, s)]
            task.nodes[0].client_before = true
            task.finish_nodes = [...graph.nodes.keys()].filter((id) => id !== 11 && id < 11)
            s.taskRecords = f.tables
                .get('task')
                .filter((r) => r.type === 1 && r.id !== 102025)
                .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10142)))
            delete s.combat
        })
        call('CampaignCreate', { group_id: 221, difficulty: 1 })
        assert.equal(state().world.map_id, 6235)
        const body = { enemy_pack_id: 10202501 },
            request = f.protocol.encode(f.protocol.byId.get(9141).req, body)
        assert.equal(
            createHash('sha256').update(request).digest('hex'),
            '774d4d5e53cb007af2e20c169f935228709f5d9324c017b93c515ae2e263e3f7',
        )
        assert.throws(
            () => call('CSWorldObjAIHeroInfo', body),
            /active task scene|not configured/,
            'pack knowledge alone cannot mint an actor',
        )
        const info = call('WorldObjEnemyInfo', { obj_id: 0, play_id: 62121 }),
            original = decode(9136, info).monster_info.monsters.find((r) => r.index === 11).uuid
        call('PlayableGetSaveData', { play_ids: [62121] })
        assert.equal(
            state().playableRuns?.[62121],
            undefined,
            'the actual native sequence has not started this playable',
        )
        const before = structuredClone(state()),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
        const packets = call('CSWorldObjAIHeroInfo', body),
            reply = decode(9141, packets)
        assert.equal(reply.uuid, original, '9141 must reuse the UUID already released by9136')
        assert.equal(reply.enemy_pack_id, 10202501)
        const hpIndex = packets.findIndex((p) => p.id === 10009),
            replyIndex = packets.findIndex((p) => p.id === 9141)
        assert(hpIndex >= 0 && hpIndex < replyIndex, 'the sync block must precede native actor creation')
        assert.equal(decode(10009, packets).infos.find((r) => r.uuid === original).alive_state, 0)
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().player, before.player)
        assert.deepEqual(state().storyCampaign, before.storyCampaign)
        assert.deepEqual(state().playableRuns, before.playableRuns)
        assert.deepEqual(state().playableFinishes, before.playableFinishes)
        assert.deepEqual(state().playableEnemies, before.playableEnemies)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        assert.equal(decode(9141, call('CSWorldObjAIHeroInfo', body)).uuid, original)
        call('PlayableCancel', { playId: 62121 })
        assert.equal(state().playableRuns[62121], undefined)
        assert.throws(
            () => call('CSWorldObjAIHeroInfo', body),
            /active task scene|not configured/,
            'Cancel is not a first-time preparation state',
        )
        const renewed = call('WorldObjEnemyInfo', { obj_id: 0, play_id: 62121 })
        assert.equal(decode(9136, renewed).monster_info.monsters.find((row) => row.index === 11).uuid, original)
        assert.equal(
            decode(9141, call('CSWorldObjAIHeroInfo', body)).uuid,
            original,
            'a new source query renews preparation without minting a duplicate',
        )
        assert.equal(state().playableRuns[62121], undefined)
        const key = '6235:0:62121',
            fingerprint = state().playableEnemies[key].config_fingerprint
        f.store.transact(f.session.id, 0, (s) => {
            s.playableEnemies[key].config_fingerprint = '0'.repeat(64)
        })
        assert.throws(
            () => call('CSWorldObjAIHeroInfo', body),
            /active task scene|not configured/,
            'a stale source cannot authorize the preparation query',
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.playableEnemies[key].config_fingerprint = fingerprint
        })
        assert.throws(
            () => call('CSWorldObjAIHeroInfo', { enemy_pack_id: 10800101 }),
            /active task scene|not configured/,
        )
        call('PlayableStart', { u32: 62121 })
        assert.equal(state().playableRuns[62121].status, 1, 'only the actual start changes gameplay state')
        assert.equal(decode(9141, call('CSWorldObjAIHeroInfo', body)).uuid, original)
    } finally {
        f.store.close()
    }
})
