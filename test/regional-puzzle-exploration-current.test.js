import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture, CaptureError } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { observeRegionalPuzzleExploration, restoreCapturedRegionalPuzzles } from '../src/regional-puzzle-exploration.js'
import { savedWorldObjectSnapshot } from '../src/saved-world-objects.js'

test('supplemental owner resets supply only pre-login puzzle evidence, never later progress or inventory', (t) => {
    const f = petModelFixture('extra-regional-roots')
    t.after(() => f.store.close())
    const { protocol, tables, game, session } = f,
        uid = session.id,
        at = game.clock()
    const mission = (num) => game.packet(9125, { mission_info: [{ exploration_id: 100004701, num, complete: false }] })
    const main = officialCapture(protocol, [...f.entryPackets, mission(1)]).join('\n')
    const scene = (id) =>
        officialCapture(protocol, [
            game.packet(9103, {
                cmd: 256,
                creator_id: id,
                player_id: id,
                map_id: 100,
                map_info: { players: [{ player_id: id }] },
            }),
            game.packet(9103, {
                cmd: 5,
                creator_id: id,
                map_id: 100,
                map_info: {
                    creator_id: id,
                    map_id: 100,
                    objs: [
                        { obj_id: 400257, time: at - 1, complete: true, active: false, across_day: true },
                        { obj_id: 400251, time: at + 1, complete: true, active: false, across_day: true },
                    ],
                },
            }),
            mission(2),
            game.packet(5008, { sbag_infos: { items: [{ itemtype: 3, itemid: 300000, itemnum: 9999 }] } }),
        ]).join('\n')
    assert.throws(() => readCapture(protocol, main, [scene(uid + 1)]), CaptureError)
    const imported = (parts) =>
        captureState({ tables, game, capture: readCapture(protocol, main, parts), openId: 'imported', now: at + 20 })
            .state
    const base = imported([]),
        next = imported([scene(uid), scene(uid)])
    assert.deepEqual(Object.keys(next.regionalPuzzleExploration.entries), ['100:400257'])
    assert(next.worldObjects['100:400257'].claims.complete)
    assert.deepEqual(next.exploration, base.exploration)
    assert.deepEqual(next.player.sbag_infos, base.player.sbag_infos)
})

test('captured regional roots preserve prior rewards, reject replays and credit the next distinct puzzle', () => {
    const f = petModelFixture('captured-puzzle-roots')
    try {
        const at = 1797342616,
            uid = f.session.id,
            mission = 100004701
        const root = (obj_id) => ({
            obj_id,
            active: false,
            complete: true,
            across_day: true,
            time: at - 120,
            next_time: 0,
        })
        const packet = (cmd, objs) => ({
            name: 'CSProtoWorldMapSync',
            data: {
                creator_id: uid,
                player_id: uid,
                cmd,
                map_id: 100,
                map_info: { players: [{ player_id: uid }], objs },
            },
        })
        const capture = {
            login: [],
            later: [
                packet(256, [
                    root(400257),
                    root(400251),
                    { ...root(300408), complete: false, state_data: { complete: true } },
                ]),
                packet(1, [root(400257), root(2610121), { ...root(300408), time: at + 1 }]),
            ],
        }
        const reset = (...objs) => {
            const msg = packet(5, objs)
            msg.data.player_id = 0
            Object.assign(msg.data.map_info, { creator_id: uid, map_id: 100, players: [] })
            return msg
        }
        const objects = new WorldObjectCatalog(f.tables)
        const original = {
            map_info: [{ map_id: 100, lv: 1, exp: 355, rewards: [1], time: 0 }],
            mission_info: [
                { exploration_id: mission, num: 2, complete: false },
                { exploration_id: 100002706, num: 1, complete: false },
            ],
        }
        const extra = (streams) => {
            const s = { exploration: structuredClone(original) }
            restoreCapturedRegionalPuzzles(
                f.tables,
                s,
                {
                    login: [packet(256, [root(400257)])],
                    later: [],
                    puzzleScenes: streams,
                },
                uid,
                at,
            )
            assert.deepEqual(s.exploration, original)
            return Object.keys(s.regionalPuzzleExploration.entries).sort()
        }
        const own = packet(256, [])
        const foreignReset = reset(root(300408))
        foreignReset.data.map_info.creator_id = uid + 1
        assert.deepEqual(
            extra([
                [own, foreignReset, reset(root(400251), root(2610121))],
                [own, reset(root(400251))],
            ]),
            ['100:2610121', '100:400251', '100:400257'],
        )
        assert.deepEqual(extra([[own], [reset(root(400251))], [own, packet(6, []), reset(root(400251))]]), [
            '100:400257',
        ])
        assert.deepEqual(extra([[own, reset(root(400251), root(300408))]]), ['100:400257'])
        const conflict = { exploration: structuredClone(original) }
        conflict.exploration.mission_info[0].num = 1
        restoreCapturedRegionalPuzzles(f.tables, conflict, capture, uid, at)
        assert.deepEqual(Object.keys(conflict.worldObjects), ['100:2610121'])
        const foreign = { exploration: structuredClone(original) }
        restoreCapturedRegionalPuzzles(f.tables, foreign, capture, uid + 1, at)
        assert.equal(foreign.worldObjects, undefined)
        f.store.transact(uid, 0, (s) => {
            s.tasks = []
            Object.assign(s.world, { map_id: 100, area_id: 0, pos: objects.object(100, 400257).pos })
            s.exploration = structuredClone(original)
            restoreCapturedRegionalPuzzles(f.tables, s, capture, uid, at)
            assert.equal(observeRegionalPuzzleExploration(f.tables, s, at), null)
        })
        assert.deepEqual(f.state().exploration, original)
        assert.equal(Object.keys(f.state().regionalPuzzleExploration.entries).length, 3)
        const published = savedWorldObjectSnapshot(f.tables, f.state(), 100).find((o) => o.obj_id === 400257)
        assert(published.complete && !published.active && !published.claims)
        const collect = (id) => {
            const pos = objects.object(100, id).pos
            return f.call('WorldObjInteract', {
                objs: [
                    { obj: { obj_id: id, complete: true, pos, state_data: {} }, pos, interact_type: 0, interact_id: 0 },
                ],
            })
        }
        const inventory = structuredClone(f.state().player.sbag_infos)
        const retry = collect(400257)
        assert(!retry.some((p) => p.id === 9125))
        assert.deepEqual(f.state().player.sbag_infos, inventory)
        f.store.transact(uid, 0, (s) => {
            s.world.pos = objects.object(100, 300408).pos
        })
        const progress = collect(300408).find((p) => p.id === 9125)
        const update = f.protocol.decode(f.protocol.byId.get(9125).rsp, progress.payload)
        assert.deepEqual(update.mission_info, [{ exploration_id: mission, num: 3, complete: false }])
        assert.equal(update.map_info[0].exp, 365)
        assert.deepEqual(update.map_info[0].rewards, [1])
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(f.state().exploration.mission_info.find((m) => m.exploration_id === mission).num, 3)
        assert.equal(f.state().exploration.map_info.find((r) => r.map_id === 100).exp, 365)
    } finally {
        f.store.close()
    }
})

test('9133 publishes both nearby puzzle receipts once without recovering unrelated scene history mid-request', (t) => {
    const f = petModelFixture('regional-puzzle-batch')
    t.after(() => f.store.close())
    const objects = new WorldObjectCatalog(f.tables)
    const interaction = (obj_id) => {
        const pos = objects.object(100, obj_id).pos
        return { obj: { obj_id, complete: true, state_data: {}, pos }, pos, interact_type: 0, interact_id: 0 }
    }
    const first = interaction(400257),
        second = interaction(300067)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        Object.assign(s.world, { map_id: 100, area_id: 0, pos: first.pos })
        s.worldObjects = {
            '100:400251': {
                obj_id: 400251,
                complete: true,
                claims: { complete: true },
                pos: objects.object(100, 400251).pos,
            },
        }
    })
    const request = { objs: [first, second, first] }
    const packets = f.call('WorldObjInteract', request)
    const updates = packets.filter((p) => p.id === 9125)
    assert.equal(updates.length, 1)
    const data = f.protocol.decode(f.protocol.byId.get(9125).rsp, updates[0].payload)
    assert.deepEqual(data.mission_info.map((m) => [m.exploration_id, m.num]).sort(), [
        [100004701, 1],
        [100004702, 1],
    ])
    assert.equal(data.map_info[0].exp, 20)
    assert.equal(Object.keys(f.state().regionalPuzzleExploration.entries).length, 2)
    assert(!f.call('WorldObjInteract', request).some((p) => p.id === 9125))
    f.call('EnterGame', { open_id: f.name }, {})
    assert.equal(Object.keys(f.state().regionalPuzzleExploration.entries).length, 3)
    assert.equal(f.state().exploration.map_info.find((r) => r.map_id === 100).exp, 30)
})

test('accepted current puzzle roots accumulate regional NUM after full pickup, retain identities and recover only qualified1.0 claims', () => {
    const f = petModelFixture('regional-puzzle-exploration-current'),
        objects = new WorldObjectCatalog(f.tables),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        mission = (id = 100004701) => f.state().exploration.mission_info.find((r) => r.exploration_id === id),
        experience = () => f.state().exploration.map_info.find((r) => r.map_id === 100)?.exp ?? 0,
        place = (id) => {
            const source = objects.object(100, id)
            edit((s) => {
                s.tasks = []
                s.world.map_id = 100
                s.world.area_id = 0
                s.world.pos = source.pos
            })
            return {
                objs: [
                    {
                        obj: { obj_id: id, complete: true, state_data: {}, pos: source.pos },
                        pos: source.pos,
                        interact_type: 0,
                        interact_id: source.spawner.objectType === 37 ? 10040 : 0,
                    },
                ],
            }
        }
    try {
        const request = place(400257)
        assert.equal(objects.object(100, 400257).spawner.objectType, 161)
        assert.equal(f.state().starterProfile.mode, 'normal')
        const solve = structuredClone(request)
        solve.objs[0].obj.complete = false
        solve.objs[0].obj.state_data = { step: 4, complete: true }
        assert(!f.call('WorldObjInteract', solve).some((p) => p.id === 9125))
        assert.equal(experience(), 0)
        assert.equal(f.state().worldObjects['100:400257'].complete, false)
        assert.equal(f.state().worldObjects['100:400257'].state_data.complete, true)
        const before = f.state(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoWorldExplorationSync') throw Error('regional-puzzle-encode')
                return publish.call(this, name, ...args)
            }
            assert.throws(() => f.call('WorldObjInteract', request), /regional-puzzle-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        const packets = f.call('WorldObjInteract', request),
            progress = packets.find((p) => p.id === 9125),
            ack = packets.find((p) => p.id === 9133)
        assert(progress && packets.indexOf(progress) < packets.indexOf(ack))
        assert(packets.findIndex((p) => p.id === 5008) < packets.indexOf(progress))
        assert.deepEqual(decode(progress).mission_info, [{ exploration_id: 100004701, num: 1, complete: false }])
        assert.equal(experience(), 10)
        assert.match(f.state().worldObjects['100:400257'].claims.regional_puzzle_source_v1, /^[a-f0-9]{64}$/)
        assert(!Object.hasOwn(decode(ack).objs[0].obj, 'claims'))
        assert(!f.call('WorldObjInteract', request).some((p) => p.id === 9125))
        f.call('WorldObjInteract', place(300408))
        assert.equal(experience(), 20)
        assert.deepEqual(mission(), { exploration_id: 100004701, num: 2, complete: false })
        const star = place(400271)
        star.objs[0].obj.state_data = {}
        f.call('WorldObjInteract', star)
        assert.equal(experience(), 35)
        assert.deepEqual(mission(100004706), { exploration_id: 100004706, num: 1, complete: false })
        const inventory = structuredClone(f.state().player.sbag_infos)
        // Exact pre-ledger normal1.0 save shape, from real accepted pickups.
        edit((s) => {
            delete s.regionalPuzzleExploration
            for (const r of Object.values(s.worldObjects)) delete r.claims?.regional_puzzle_source_v1
            s.exploration = { map_info: [], mission_info: [] }
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(experience(), 35)
        assert.equal(Object.keys(f.state().regionalPuzzleExploration.entries).length, 3)
        assert.deepEqual(f.state().player.sbag_infos, inventory)
        // Reused CBT3 IDs, component-only results and changed source markers
        // must not acquire exploration credit through the migration reader.
        const old = structuredClone(f.state())
        delete old.starterProfile
        delete old.regionalPuzzleExploration
        old.exploration = { map_info: [], mission_info: [] }
        assert.equal(observeRegionalPuzzleExploration(f.tables, old, 1800000000), null)
        assert.equal(old.regionalPuzzleExploration, undefined)
        const changed = structuredClone(f.state())
        delete changed.regionalPuzzleExploration
        changed.exploration = { map_info: [], mission_info: [] }
        for (const r of Object.values(changed.worldObjects)) r.claims.regional_puzzle_source_v1 = '0'.repeat(64)
        assert.equal(observeRegionalPuzzleExploration(f.tables, changed, 1800000000), null)
        // A mutable scene cache is not the permanent count ledger.
        edit((s) => {
            s.world.map_id = 200
            s.worldObjects = {}
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(experience(), 35)
        assert.equal(mission().num, 2)
        assert.equal(Object.keys(f.state().regionalPuzzleExploration.entries).length, 3)
        assert(
            !f
                .state()
                .exploration.mission_info.some((r) =>
                    [100002702, 101001702, 101002702, 101004702].includes(r.exploration_id),
                ),
        )
    } finally {
        f.store.close()
    }
})
