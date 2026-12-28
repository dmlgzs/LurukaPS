import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { ErrorCode } from '../src/error-codes.js'

test('native Astraxiom pickup grants the configured region material before its empty9133 callback, once and atomically', () => {
    const f = petModelFixture('astraxiom-pickup-current'),
        objects = new WorldObjectCatalog(f.tables),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        count = (id) =>
            f
                .state()
                .player.sbag_infos.items.filter((i) => i.itemid === id)
                .reduce((n, i) => n + i.itemnum, 0),
        action = f.tables.get('world_interact').find((r) => r.interactAction === 10040)
    const place = (map, id) => {
        const source = objects.object(map, id)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = map
            s.world.pos = source.pos
            s.tasks = [] // isolated location checkpoint, not complete-story playback.
        })
        return {
            source,
            request: {
                objs: [
                    {
                        obj: { obj_id: id, complete: true, state_data: {}, pos: source.pos },
                        pos: source.pos,
                        interact_id: action.id,
                        interact_type: 0,
                    },
                ],
            },
        }
    }
    try {
        const main = place(100, 400271),
            before = f.state(),
            initial = count(100013)
        assert.equal(main.source.spawner.objectType, 37)
        assert.equal(main.source.row.statusReward, '')
        assert.throws(
            () => f.call('WorldObjInteract', { objs: [{ ...main.request.objs[0], interact_id: 1008 }] }),
            (e) => e.code === ErrorCode.CannotInteract,
        )
        assert.deepEqual(f.state(), before)
        const publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoSyncPlayerData' && data.sbag_infos?.items?.some((i) => i.itemid === 100013))
                    throw Error('astraxiom-bag-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => f.call('WorldObjInteract', main.request), /astraxiom-bag-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        const packets = f.call('WorldObjInteract', main.request),
            ack = packets.find((p) => p.id === 9133),
            bag = packets.find((p) => p.id === 5008 && decode(p).sbag_infos?.items?.some((i) => i.itemid === 100013))
        assert(bag && packets.indexOf(bag) < packets.indexOf(ack))
        assert.equal(count(100013), initial + 1)
        assert.deepEqual(
            decode(ack).objs[0].rewards.rewards,
            [],
            'native callback displays its own one-item fly message',
        )
        assert.deepEqual(decode(ack).objs[0].drop_ids, [])
        assert.deepEqual(f.state().worldObjects['100:400271'].claims.astraxiom_pickup_v1, { item_id: 100013, count: 1 })
        f.call('WorldObjInteract', main.request)
        assert.equal(count(100013), initial + 1)
        const city = place(101, 400770),
            cityInitial = count(100014)
        f.call('WorldObjInteract', city.request)
        assert.equal(count(100014), cityInitial + 1)
        assert.equal(count(100013), initial + 1)
        assert.equal(f.state().astraxiom, undefined, 'pickup is not altar submission')
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(count(100013), initial + 1)
        assert.equal(count(100014), cityInitial + 1)
    } finally {
        f.store.close()
    }
})
