import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { detectorTarget } from '../src/world-detectors.js'

test('current star compass searches actual Astraxiom objects, skips the collected one and keeps local-use rewards separate from pickup', () => {
    const f = petModelFixture('world-detector-current'),
        objects = new WorldObjectCatalog(f.tables),
        source = objects.object(100, 400271),
        item = 1830001,
        count = (id) =>
            f
                .state()
                .player.sbag_infos.items.filter((r) => r.itemid === id)
                .reduce((n, r) => n + r.itemnum, 0),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        assert.equal(f.tables.find('common_item', item).useFunction, '100|3')
        assert.equal(source.spawner.objectType, 37)
        f.call('GMCommand', modelCommand('give', [3, item, 3]))
        f.store.transact(f.session.id, 0, (s) => {
            // Isolate this location checkpoint from automatic story transfers;
            // these prerequisite flags are not a full-story test or rewards.
            s.tasks = []
            s.taskRecords = f.tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
            s.world.map_id = 100
            s.world.pos = source.pos
        })
        const before = structuredClone(f.state()),
            material = count(100013),
            stock = count(item),
            found = f.call('FindUnCompletedWorldObj', { item_id: item }),
            ack = found.find((p) => p.id === 11075)
        assert.equal(decode(ack).obj_id, source.row.id)
        assert.equal(count(item), stock - 1)
        assert.equal(count(100013), material, 'search does not grant the collectible')
        assert.deepEqual(f.state().worldObjects, before.worldObjects)
        assert(found.findIndex((p) => p.id === 5008) < found.indexOf(ack))
        const action = f.tables.get('world_interact').find((row) => row.interactAction === 10040)
        f.call('WorldObjInteract', {
            objs: [
                {
                    obj: { obj_id: source.row.id, complete: true, state_data: {}, pos: source.pos },
                    pos: source.pos,
                    interact_id: action.id,
                    interact_type: 0,
                },
            ],
        })
        assert.equal(count(100013), material + 1)
        assert.equal(count(item), stock - 1, 'picking up does not spend another compass')
        assert(f.state().worldObjects['100:400271'].claims.astraxiom_pickup_v1)
        const completed = structuredClone(f.state()),
            next = detectorTarget(f.tables, f.state(), item, f.game.clock())
        assert(next > 0 && next !== source.row.id, 'completed source is no longer the nearest unfinished target')
        const ordinary = f.call('UseItem', { itemid: item, num: 1, args: [] }),
            used = ordinary.find((p) => p.id === 6030)
        assert.deepEqual(
            decode(used).rewards,
            [],
            'local detector callback must not pretend to be11075 or a pickup reward',
        )
        assert.equal(count(item), stock - 2)
        assert.equal(count(100013), material + 1)
        assert.deepEqual(f.state().worldObjects, completed.worldObjects)
        assert.deepEqual(f.state().world.pos, source.pos)
    } finally {
        f.store.close()
    }
})
