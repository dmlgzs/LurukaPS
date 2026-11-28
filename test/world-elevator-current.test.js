import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import rules from '../configs/world-elevator-rules.json' with { type: 'json' }
import { petPuzzleProgressValue } from '../src/pet-puzzle-progress.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'

test('current mechanism sync precedes the9138 callback, preserves sparse children and remains separate from chest collection', () => {
    const f = petModelFixture('current-elevator-mechanism'),
        id = 1300843,
        location = new WorldObjectCatalog(f.tables).object(100, id),
        call = (name, request) =>
            f.call(name, request).map((packet) => ({
                ...packet,
                data: f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
            }))
    try {
        const blueprint = f.tables.find('world_blueprint', location.row.blueprint || location.spawner.blueprint)
        assert(rules.blueprints.some((row) => row.path === blueprint.path && row.target_steps.includes(1)))
        assert.equal(
            rules.blueprints[0].asset_sha256,
            '7facff6f1994cd07abb41a1ea8e20078d4b45fb4b38b844b364eb19a8b089717',
        )
        const attribute = Number(
                blueprint.param
                    .split('|')
                    .find((part) => part.startsWith('puzzleAttrs#'))
                    .split('#')[1],
            ),
            petRow = f.tables
                .get('pet')
                .find(
                    (row) =>
                        row.IsCatch === 1 &&
                        String(row.element).split('|').map(Number).includes(attribute) &&
                        petModelEligibility(f.tables, row.id).eligible,
                ),
            pet = f.owned(petRow.id),
            count = () => petPuzzleProgressValue(f.tables, f.state(), [12048, 0, 0, 20])
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = location.pos
            s.worldObjects = {
                '100:1300843': {
                    obj_id: id,
                    complete: false,
                    state_data: { step: 0, children: [{ step: 3, complete: false }] },
                    claims: {},
                },
            }
        })
        const player = structuredClone(f.state().player),
            world = structuredClone(f.state().world)
        const result = call('WorldMapTakeElevator', { obj_id: id, floor: 1 }),
            sync = result.find((row) => row.id === 9103),
            reply = result.find((row) => row.id === 9138)
        assert(result.indexOf(sync) < result.indexOf(reply))
        assert.equal(reply.data.obj.state_data.step, 1)
        assert.equal(reply.data.obj.active, true)
        assert.equal(reply.data.obj.complete, false)
        assert.deepEqual(reply.data.obj.state_data.children, [{ step: 3, complete: false, children: [] }])
        assert.equal(sync.data.map_info.objs[0].active, true)
        assert.deepEqual(f.state().player, player)
        assert.deepEqual(f.state().world, world)
        assert.equal(count(), 0, 'the floor acknowledgement is not the final marked reward completion')
        const after = structuredClone(f.state())
        assert(!call('WorldMapTakeElevator', { obj_id: id, floor: 1 }).some((row) => row.id === 9103))
        assert.deepEqual(f.state(), after)
        assert.throws(() => call('WorldMapTakeElevator', { obj_id: id, floor: 2 }))
        assert.deepEqual(f.state(), after)
        const claim = {
            objs: [
                {
                    obj: { obj_id: id, complete: true, state_data: { step: 1, complete: true } },
                    ext_context: { ext_type: 1, ext_uint32_1: attribute, ext_uint64_1: pet.guid },
                },
            ],
        }
        const reward = call('WorldObjInteract', claim).find((row) => row.id === 9133).data.objs[0].rewards
        assert(reward.rewards.length > 0)
        assert.equal(count(), 1, 'the current graph marked this completed chest as a Kibo puzzle')
        const paid = structuredClone(f.state().player)
        assert.deepEqual(
            call('WorldObjInteract', claim).find((row) => row.id === 9133).data.objs[0].rewards.rewards,
            [],
        )
        assert.deepEqual(f.state().player, paid)
        assert.equal(count(), 1)
        const saved = structuredClone(f.state().worldObjects['100:' + id])
        call('WorldMapTakeElevator', { obj_id: id, floor: 1 })
        assert.deepEqual(f.state().worldObjects['100:' + id], saved, 'late mechanism ACK cannot undo collected state')
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().worldObjects['100:' + id], saved)
        assert.equal(count(), 1)
    } finally {
        f.store.close()
    }
})
