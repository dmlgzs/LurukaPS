import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { combatState } from '../src/combat-state.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'

function fixture(t, name) {
    const f = petModelFixture(name)
    t.after(() => f.store.close())
    const pet = f.owned(500024),
        hero = f.state().player.heros_info.heros.find((h) => h.type === 1)
    f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: hero.guid, pet_guid: pet.guid }] })
    const edit = (fn) => f.store.transact(f.session.id, 0, fn)
    edit((s) => {
        delete s.pendingTaskScene
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10045)))
        const b = combatState(s, 1800000000)
        b.entities[pet.guid] = { uuid: pet.guid, sp: 37 }
        b.friendlyPets = {
            [pet.guid]: {
                version: 1,
                uuid: pet.guid,
                hp: 366,
                max_hp: 1000,
                alive_state: 1,
                remaining: 19,
                duration: 30,
                clock: { session: 'a'.repeat(64), at: 1800000000, ready: true, running: true },
            },
        }
    })
    const read = (frames, id) =>
        frames.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const check = (frames, map) => {
        const { combat, world } = f.state()
        assert.equal(world.map_id, map)
        assert.equal(combat?.map_id, map)
        assert.equal(combat.entities[pet.guid], undefined)
        assert.equal(combat.petSp?.[pet.guid], 37)
        const life = combat.friendlyPets[pet.guid]
        assert.equal(life.remaining, 19)
        assert.equal(life.clock.ready, false)
        assert.equal(life.clock.running, false)
        assert(read(frames, 9103).some((w) => w.map_id === map && w.cmd === 256))
        const info = read(frames, 10009)
            .flatMap((v) => v.infos)
            .find((item) => item.uuid === pet.guid)
        // A rebuilding pet shows the recovered fraction even while down.
        assert.equal(life.hp, Math.floor(life.max_hp * (1 - 19 / 30)))
        assert.deepEqual([info?.hp, info?.alive_state, info?.sp], [life.hp, 1, 37])
    }
    return { ...f, edit, check, read }
}

test('9100 and 9132 return the current picture sequence to 9103 only for presentation 7', (t) => {
    const f = fixture(t, 'world-transfer-pictures')
    f.edit((s) => {
        s.world.points = [10045, 20005]
    })
    const presentation = { client_trans_data: 7, client_trans_pictures: [21, 8, 21] }
    const read = (name, request, cmd) => f.read(f.call(name, request), 9103).find((p) => p.cmd === cmd)
    const local = read('WorldPoint', { point_id: 10045, ...presentation }, 19)
    assert.deepEqual(local.client_trans_pictures, presentation.client_trans_pictures)
    const village = read('WorldPoint', { point_id: 20005, ...presentation }, 256)
    assert.equal(village.client_trans_data, 7)
    assert.deepEqual(village.client_trans_pictures, presentation.client_trans_pictures)
    const world = read('EnterWorldMap', { map_id: 100, point_id: 10045, ...presentation }, 256)
    assert.deepEqual(world.client_trans_pictures, presentation.client_trans_pictures)
    const ordinary = read('WorldPoint', { point_id: 10045, ...presentation, client_trans_data: 2 }, 19)
    assert.deepEqual(ordinary.client_trans_pictures, [])
    assert.deepEqual(read('EnterWorldMap', { map_id: 100, reconnect: true }, 256).client_trans_pictures, [])
    assert.equal(f.state().world.client_trans_pictures, undefined)
    assert.deepEqual(f.state().world.points, [10045, 20005])
})
test('9100 without a point uses the main birth across scenes but keeps the same-scene reconnect position', (t) => {
    const f = fixture(t, 'world-main-entry')
    const enter = (request) => f.call('EnterWorldMap', request)
    const points = structuredClone(f.state().world.points)
    const village = enter({ map_id: 200, point_id: 0 })
    f.check(village, 200)
    assert.equal(f.state().world.point_id, 20005)
    assert.deepEqual(f.state().world.pos, f.tables.position(f.tables.find('world_borthpos', 20005)).pos)
    const saved = { ...f.state().world.pos, x: f.state().world.pos.x + 798 }
    f.edit((s) => {
        s.world.pos = saved
    })
    const again = enter({ map_id: 200, reconnect: true })
    assert.deepEqual(
        f
            .read(again, 9103)
            .find((msg) => msg.cmd === 256)
            .map_info.players[0].move.at(-1).pos,
        saved,
    )
    assert.deepEqual(f.state().world.pos, saved)
    f.check(enter({ map_id: 100 }), 100)
    assert.equal(f.state().world.point_id, 10045)
    assert.deepEqual(f.state().world.points, points)
    enter({ map_id: 200, point_id: 20001 })
    assert.equal(f.state().world.point_id, 20001)
})

test('9100 and cross-map 9132 preserve downed pet and entity SP while a local point keeps the encounter', (t) => {
    const f = fixture(t, 'world-transfer-vitals')
    f.edit((s) => {
        s.world.points = [10045, 20005]
    })
    const epoch = f.state().combat.runtimeEpoch
    const pose = f.call('WorldPoint', { point_id: 10045 })
    assert.equal(f.state().combat.runtimeEpoch, epoch)
    assert.equal(f.read(pose, 9103)[0].cmd, 19)
    assert.equal(f.read(pose, 10009).length, 0)
    f.check(f.call('WorldPoint', { point_id: 20005 }), 200)
    assert(f.state().combat.runtimeEpoch > epoch)
    f.check(f.call('EnterWorldMap', { map_id: 100, point_id: 10045 }), 100)
    f.check(f.call('WorldMapReturnLast'), 200)
})

test('9100 task transfer keeps the real party through the configured village interiors', (t) => {
    const f = fixture(t, 'world-transfer-task')
    const graph = new TaskGraphs(f.tables).get(106018)
    f.edit((s) => {
        s.tasks = [{ task_id: 106018, nodes: [makeNode(graph, 22, s)], finish_nodes: [], reward_nodes: [] }]
    })
    const enter = (map_id, point_id) => f.call('EnterWorldMap', { map_id, point_id, task_id: 106018, node_id: 22 })
    f.check(enter(250, 25001), 250)
    f.check(enter(251, 25101), 251)
})

function stageRecovery(f) {
    const graph = new TaskGraphs(f.tables).get(106018)
    f.edit((s) => {
        s.tasks = [
            {
                task_id: 106018,
                nodes: [{ ...makeNode(graph, 22, s), client_before: true }],
                finish_nodes: [],
                reward_nodes: [],
            },
        ]
        s.taskEpochs[106018] = 1
        s.taskRecords = f.tables
            .get('task')
            .filter((r) => r.type === 1 && r.id !== 106018)
            .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
        s.taskSceneReceipts = {}
    })
}

test('a live task scene correction restores the real party after transfer', (t) => {
    const f = fixture(t, 'task-live-party')
    stageRecovery(f)
    f.check(f.call('SetHomeName', { name: Buffer.from('test').toString('base64') }), 250)
    assert.equal(f.state().worldHistory.at(-1).point_id, 10045)
})

test('login task scene correction preserves downed progress without advancing the offline clock', (t) => {
    const f = fixture(t, 'task-login-party')
    stageRecovery(f)
    const session = {}
    f.call('EnterGame', { open_id: f.name }, session)
    assert.equal(f.state().world.map_id, 250)
    f.check(f.call('EnterWorldMap', { map_id: 250, reconnect: true }, session), 250)
})
