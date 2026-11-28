import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { observePhotoExploration } from '../src/photo-exploration.js'
import { ErrorCode } from '../src/error-codes.js'

test('current C# scenic capture9904 credits the bound world root once, independently of playable cancellation and map-local IDs', () => {
    const f = petModelFixture('photo-exploration-current'),
        objects = new WorldObjectCatalog(f.tables),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        report = (map, id) => f.call('ClientBehaviourRecord', { key: 13059, args: [map, id, 1] }),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        exp = (map) => f.state().exploration.map_info.find((r) => r.map_id === map)?.exp ?? 0,
        place = (map, id) => {
            const source = objects.object(map, id)
            edit((s) => {
                s.tasks = []
                s.world.map_id = map
                s.world.area_id = 0
                s.world.pos = source.pos
            })
            return source
        }
    try {
        const main = place(100, 400296)
        assert.equal(main.row.expandId, 11028)
        assert(
            !report(100, 0).some((p) => p.id === 9125),
            'native missing-unit sentinel is an acknowledged no-credit callback',
        )
        assert.equal(exp(100), 0)
        assert.equal(f.state().photoExploration, undefined)
        // The successful no-op also runs ordinary task housekeeping. Snapshot
        // after it so rejected source reports still prove full atomicity.
        const pristine = f.state()
        assert.throws(
            () => report(100, 400296),
            (e) => e.code === ErrorCode.PlayableNotStart,
        )
        assert.deepEqual(f.state(), pristine)
        f.call('PlayableStart', { u32: main.row.expandId })
        assert.equal(exp(100), 0, 'opening the current photograph page is not a captured photo')
        const active = f.state()
        assert.throws(
            () => report(101, 400296),
            (e) => e.code === ErrorCode.PlayerNotInMap,
        )
        assert.throws(
            () => report(100, main.row.expandId),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => f.call('ClientBehaviourRecord', { key: 13059, args: [100, 400296, 2] }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(f.state(), active)
        edit((s) => {
            s.world.pos = { ...main.pos, x: main.pos.x + 100000 }
        })
        const remote = f.state()
        assert.throws(
            () => report(100, 400296),
            (e) => e.code === ErrorCode.InteractDistanceTooFar,
        )
        assert.deepEqual(f.state(), remote)
        edit((s) => {
            s.world.pos = main.pos
        })
        f.call('ClientBehaviourRecord', { key: 13033, args: [100, 100004, 1] })
        assert.equal(exp(100), 0, 'the general regional photo report is not a scenic point identity')
        const before = f.state(),
            packet = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoWorldExplorationSync') throw Error('photo-progress-encode')
                return packet.call(this, name, ...args)
            }
            assert.throws(() => report(100, 400296), /photo-progress-encode/)
        } finally {
            f.game.packet = packet
        }
        assert.deepEqual(f.state(), before)
        const result = report(100, 400296),
            progress = result.find((p) => p.id === 9125),
            ack = result.find((p) => p.id === 9904)
        assert(progress && ack && result.indexOf(progress) < result.indexOf(ack))
        assert.deepEqual(decode(progress).mission_info, [{ exploration_id: 100004401, num: 1, complete: true }])
        assert.equal(exp(100), 10)
        assert.equal(f.state().playableFinishes?.[11028], undefined, 'a photo page is not forcibly finished')
        assert.equal(f.state().playableRuns[11028].status, 1)
        assert(!report(100, 400296).some((p) => p.id === 9125))
        f.call('PlayableCancel', { playId: 11028 })
        assert(!report(100, 400296).some((p) => p.id === 9125), 'idempotent accepted replay needs no new running page')
        const city = place(101, 400296)
        assert.equal(city.row.expandId, 20109)
        f.call('PlayableStart', { u32: 20109 })
        const cityProgress = report(101, 400296).find((p) => p.id === 9125)
        assert.deepEqual(decode(cityProgress).mission_info, [{ exploration_id: 101003401, num: 1, complete: true }])
        assert.equal(exp(100), 10)
        assert.equal(exp(101), 10)
        f.call('PlayableCancel', { playId: 20109 })
        const inventory = structuredClone(f.state().player.sbag_infos)
        // A trusted new receipt can restore an interrupted progress snapshot.
        edit((s) => {
            s.exploration = { map_info: [], mission_info: [] }
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(exp(100), 10)
        assert.equal(exp(101), 10)
        assert.deepEqual(f.state().player.sbag_infos, inventory)
        assert.equal(Object.keys(f.state().photoExploration.entries).length, 2)
        const legacy = structuredClone(f.state())
        delete legacy.photoExploration
        legacy.exploration = { map_info: [], mission_info: [] }
        legacy.clientBehaviour = [{ key: 13059, args: [100, 400296, 1], time: 1 }]
        assert.equal(
            observePhotoExploration(f.tables, legacy, 1800000000),
            null,
            'unvalidated old telemetry cannot mint a completion',
        )
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(exp(100), 10)
        assert.equal(exp(101), 10)
    } finally {
        f.store.close()
    }
})
