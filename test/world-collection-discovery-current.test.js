import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('9133 LOCAL harvest uses the configured crop roll and reward-only resource aliases', () => {
    const f = petModelFixture('harvest-alias-current')
    try {
        const catalog = new WorldObjectCatalog(f.tables)
        const collect = (map, obj_id) => {
            const { pos } = catalog.object(map, obj_id)
            f.store.transact(f.session.id, 0, (s) => {
                s.tasks = []
                s.world.map_id = map
                s.world.pos = pos
            })
            const entry = f.protocol.byName.get('CSProtoWorldObjInteract')
            const packets = f.call('WorldObjInteract', {
                objs: [{ obj: { obj_id, complete: true, state_data: { step: 1 } }, pos, interact_type: 2 }],
            })
            return f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload).objs[0]
        }
        assert.deepEqual(collect(100, 400624).drop_ids, [45001])
        assert.deepEqual(
            collect(101, 1301313).rewards.rewards.map((r) => r.itemid),
            [305902],
        )
        assert.deepEqual(collect(101, 1301313).rewards.rewards, [])
        assert.deepEqual(f.state().worldCollectedIds, [4001])
    } finally {
        f.store.close()
    }
})
test('9133 crop hit advances state once and pays only the final weighted drop from the live capture', () => {
    const f = petModelFixture('crop-collect-current')
    try {
        const pos = { x: -9528, y: 23673, z: -95418 },
            end = { ...pos, y: 23753 }
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = pos
        })
        const entry = f.protocol.byName.get('CSProtoWorldObjInteract')
        const collect = (obj_id, step) => {
            const packets = f.call('WorldObjInteract', {
                objs: [
                    { obj: { obj_id, complete: false, state_data: { step: 1 } }, pos, interact_type: 2 },
                    {
                        obj: { obj_id, complete: true, state_data: { step }, pos: end },
                        pos: end,
                        interact_type: 2,
                        element_id: 108001097,
                    },
                ],
            })
            return f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload).objs
        }
        // 20261206054800 lines 4, 5 and 9. The first row is a hit, not a
        // second harvest. Proto2 can omit the default step on the closing row.
        const [hit, final] = collect(400613, undefined)
        assert.equal(hit.obj.active, true)
        assert.deepEqual(hit.rewards.rewards, [])
        assert.deepEqual(hit.drop_ids, [])
        assert.equal(final.obj.complete, true)
        assert.equal(final.obj.active, false)
        assert.equal(final.obj.state_data.step, 1)
        assert.equal(final.obj.last_reward_step, 0)
        assert.deepEqual(final.drop_ids, [45003])
        assert.deepEqual(
            final.rewards.rewards.map((r) => [r.itemid, r.itemnum]),
            [[400401, 1]],
        )
        assert.deepEqual(
            collect(400613, 0).flatMap((r) => r.rewards.rewards),
            [],
        )
        assert.equal(f.state().worldMaterialCollectionProgress.count, 1)
        // Use another real source at the first roll in the high-grade interval.
        const other = new WorldObjectCatalog(f.tables).object(100, 400614)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pos = other.pos
        })
        f.game.rng = (n) => (n === 100 ? 80 : 0)
        const [, high] = collect(400614, 0)
        assert.deepEqual(
            high.rewards.rewards.map((r) => [r.itemid, r.itemnum]),
            [[400402, 1]],
        )
        assert.deepEqual(f.state().worldCollectedIds, [4003])
    } finally {
        f.store.close()
    }
})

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
        const projected = []
        f.protocol.encode = function (type, data, ...args) {
            if (type === f.protocol.byId.get(5008).rsp && (data.heros_info || data.group_mgrs)) projected.push(type)
            return encode.call(this, type, data, ...args)
        }
        let frames
        try {
            frames = collect(400613)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(projected, [])
        assert.deepEqual(ids(frames), [4003])
        const ack = frames.findIndex((p) => p.id === 9133)
        assert(frames.findIndex((p) => p.id === mark.id) < ack)
        const bag = frames.find((p) => p.id === 5008)
        assert(bag && frames.indexOf(bag) < ack)
        const delta = f.protocol.decode(f.protocol.byId.get(bag.id).rsp, bag.payload)
        assert(delta.sbag_infos.items.some((item) => item.itemid === 400401 && item.itemnum > 0))
        assert(!frames.some((p) => p.id === 11055))
        const scene = frames.filter((p) => p.id === 9103)
        assert.equal(scene.length, 1)
        assert(frames.indexOf(scene[0]) > ack)
        const sync = f.protocol.decode(f.protocol.byId.get(9103).rsp, scene[0].payload)
        assert.equal(sync.cmd, 2)
        assert.deepEqual(
            sync.map_info.objs.map((o) => [o.obj_id, o.active, o.complete, o.across_day]),
            [[400613, false, true, true]],
        )
        assert.deepEqual(ids(collect(400614)), [])
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.worldCollectedIds, [4003])
        assert.deepEqual(ids(f.call('EnterGame', { open_id: f.name }, {})), [4003])
    } finally {
        f.store.close()
    }
})
