import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('ordinary daily resources reset complete and partial states at the current business boundary without rewards or offline accumulation', () => {
    const f = petModelFixture('world-daily-collection-current'),
        world = new WorldObjectCatalog(f.tables),
        fruit = world.object(100, 200874),
        wood = world.object(100, 400374),
        boundary = Date.UTC(2027, 0, 17, 20) / 1000,
        key = (source) => `100:${source.row.id}`,
        record = (source) => f.state().worldObjects?.[key(source)],
        count = () =>
            f
                .state()
                .player.sbag_infos.items.filter((row) => row.itemid === 400601)
                .reduce((n, row) => n + row.itemnum, 0),
        mapEntry = f.protocol.byName.get('CSProtoWorldMapSync'),
        interactEntry = f.protocol.byName.get('CSProtoWorldObjInteract'),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        resets = (frames) =>
            frames.filter((p) => p.id === mapEntry.id).flatMap((p) => decode(p).map_info?.default_objs ?? []),
        request = { objs: [{ obj: { obj_id: fruit.row.id, complete: true, state_data: {} }, interact_type: 2 }] },
        reward = (frames) => decode(frames.find((p) => p.id === interactEntry.id)).objs[0].rewards.rewards,
        packet = f.game.packet
    let now = boundary - 60
    f.game.clock = () => now
    try {
        assert.equal(f.tables.get('game').find((row) => row.title === 'DAILY_REFRESH_TIME').value, '4')
        for (const source of [fruit, wood]) {
            assert.equal(source.spawner.objectType, 12)
            assert.equal(source.spawner.spawnerReborn, '2')
            assert(!source.row.appearCond && !source.row.disappearCond && !source.row.isstory)
        }
        f.store.transact(f.session.id, 0, (s) => {
            // A loaded ordinary world and a saved partially gathered tree;
            // no completed fruit or daily-reset receipt is injected.
            s.tasks = []
            s.world.map_id = 100
            s.world.client_loaded = true
            s.world.pos = fruit.pos
            s.worldObjects ??= {}
            delete s.worldDailyCollectionClock // Earlier saves had no calendar cache.
            s.worldObjects[key(wood)] = {
                obj_id: wood.row.id,
                active: true,
                complete: false,
                pos: wood.pos,
                time: 0, // Preserve unknown old acquisition time; do not backdate it.
                state_data: { step: 1, complete: false },
                claims: { 'step:1': true },
            }
        })
        const initial = count()
        const scheduled = f.game.tick(f.session.id, f.session)
        assert(!resets(scheduled).includes(wood.row.id), 'undated partial state is not reset retroactively')
        assert.equal(record(wood).next_time, boundary, 'an idle old account arms its next known boundary')
        assert.equal(record(wood).time, 0)
        assert.equal(count(), initial)
        assert.equal(reward(f.call('WorldObjInteract', request))[0].itemid, 400601)
        assert.equal(count(), initial + 1)
        assert.equal(record(fruit).next_time, boundary)
        assert.equal(record(wood).time, 0)
        assert.equal(record(wood).next_time, boundary)
        assert.equal(record(wood).state_data.step, 1, 'undated history is preserved until the next known reset')
        assert.deepEqual(reward(f.call('WorldObjInteract', request)), [])
        now = boundary - 1
        assert(!resets(f.game.tick(f.session.id, f.session)).includes(fruit.row.id))
        assert.equal(record(fruit).complete, true)
        now = boundary
        const before = f.state(),
            disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
            beforeDisk = disk()
        let intercepted = false
        f.game.packet = function (id, value, ...args) {
            if ((id === mapEntry.id || id === mapEntry.name) && value?.map_info?.default_objs?.includes(fruit.row.id)) {
                intercepted = true
                throw new Error('daily resource reset encoding failed')
            }
            return packet.call(this, id, value, ...args)
        }
        assert.throws(() => f.game.tick(f.session.id, f.session), /daily resource reset encoding failed/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), beforeDisk)
        f.game.packet = packet
        const reset = f.game.tick(f.session.id, f.session)
        assert(resets(reset).includes(fruit.row.id))
        assert(resets(reset).includes(wood.row.id))
        for (const source of [fruit, wood]) {
            assert.equal(record(source).active, true)
            assert.equal(record(source).complete, false)
            assert.deepEqual(record(source).state_data, { step: 0, complete: false })
            assert.deepEqual(record(source).claims, {})
            assert.deepEqual(JSON.parse(disk().state).worldObjects[key(source)], record(source))
        }
        assert.equal(count(), initial + 1, 'reset changes world state, not inventory')
        assert(!resets(f.game.tick(f.session.id, f.session)).includes(fruit.row.id))
        const queried = f.call('ClientQueryObjInfo', { obj_id: [fruit.row.id, wood.row.id] }),
            queryEntry = f.protocol.byName.get('CSProtoClientQueryObjInfo')
        assert(decode(queried.find((p) => p.id === queryEntry.id)).data_list.every((row) => row.state === 1))
        now++
        assert.equal(reward(f.call('WorldObjInteract', request))[0].itemnum, 1)
        assert.equal(count(), initial + 2)
        assert.equal(record(fruit).next_time, boundary + 86400)
        assert.deepEqual(reward(f.call('WorldObjInteract', request)), [])
        // Several unplayed daily periods regenerate one current resource;
        // they do not generate an accumulated inventory reward.
        now = boundary + 3 * 86400 + 600
        assert(resets(f.game.tick(f.session.id, f.session)).includes(fruit.row.id))
        assert.equal(count(), initial + 2)
        assert.equal(reward(f.call('WorldObjInteract', request))[0].itemnum, 1)
        assert.equal(count(), initial + 3)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
