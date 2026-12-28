import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('current collection pays immediately once; login preserves incomplete historical reward receipts without backfilling', () => {
    const f = petModelFixture('login-no-collection-backfill'),
        object = new WorldObjectCatalog(f.tables).object(701, 400098),
        request = {
            objs: [
                {
                    obj: { obj_id: object.row.id, complete: true, state_data: { children: [] }, pos: object.pos },
                    pos: object.pos,
                    interact_type: 1,
                    tool_type: 1,
                    tool_cfg_id: 1,
                },
            ],
        },
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        response = (packets) => decode(packets.find((packet) => packet.id === 9133)).objs[0],
        rewards = () =>
            structuredClone({
                bag: f.state().player.sbag_infos,
                currency: f.state().player.currency,
            })
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = 701
            state.world.pos = object.pos
        })
        const first = response(f.call('WorldObjInteract', request))
        assert(first.rewards.rewards.length > 0)
        assert.equal(first.obj.complete, true)
        assert.equal(first.obj.active, false)
        const paid = rewards()
        assert.deepEqual(response(f.call('WorldObjInteract', request)).rewards.rewards, [])
        assert.deepEqual(rewards(), paid)
        const key = '701:' + object.row.id
        f.store.transact(f.session.id, 0, (state) => {
            const saved = state.worldObjects[key]
            assert.equal(saved.claims.finalDrop_v2, true)
            delete saved.claims.finalDrop_v2
            delete saved.claims['step:1']
            saved.state_data.step = 1
        })
        const saved = structuredClone(f.state().worldObjects[key])
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(rewards(), paid, 'login cannot pay a missing historical final/stage receipt')
        assert.deepEqual(f.state().worldObjects[key], saved, 'login cannot invent historical reward receipts')
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(rewards(), paid)
        assert.deepEqual(response(f.call('WorldObjInteract', request)).rewards.rewards, [])
    } finally {
        f.store.close()
    }
})
