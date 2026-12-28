import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { observeRegionalPuzzleExploration } from '../src/regional-puzzle-exploration.js'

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
