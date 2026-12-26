import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('9133 sends new collection ids in 9126 only on successful collection and restores them on login', () => {
    const f = petModelFixture('collection-discovery')
    try {
        const world = new WorldObjectCatalog(f.tables)
        const mark = f.protocol.byName.get('CSProtoWorldMapMarkListSync')
        const ids = (frames) =>
            frames.filter((p) => p.id === mark.id).flatMap((p) => f.protocol.decode(mark.rsp, p.payload).collect_ids)
        const collect = (id) => {
            const { pos } = world.object(100, id)
            f.store.transact(f.session.id, 0, (s) => {
                s.tasks = []
                s.world.map_id = 100
                s.world.pos = pos
            })
            return f.call('WorldObjInteract', {
                objs: [
                    {
                        obj: { obj_id: id, complete: true, state_data: {}, pos },
                        pos,
                        interact_type: 2,
                        element_id: 108001097,
                    },
                ],
            })
        }
        assert.deepEqual(ids(f.call('GMCommand', modelCommand('give', [3, 400401, 1]))), [])
        const encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === mark.rsp) throw Error('collection mark encoding failed')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => collect(400613), /collection mark encoding failed/)
        } finally {
            f.protocol.encode = encode
        }
        assert(!f.state().worldCollectedIds?.length)
        assert(!f.state().worldObjects['100:400613']?.complete)
        const frames = collect(400613)
        assert.deepEqual(ids(frames), [4003])
        assert(frames.findIndex((p) => p.id === mark.id) < frames.findIndex((p) => p.id === 9133))
        assert.deepEqual(ids(collect(400614)), [])
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.worldCollectedIds, [4003])
        assert.deepEqual(ids(f.call('EnterGame', { open_id: f.name }, {})), [4003])
    } finally {
        f.store.close()
    }
})
