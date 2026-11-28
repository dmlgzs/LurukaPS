import test from 'node:test'
import assert from 'node:assert/strict'
import { worldCollectionProgressFixture } from './world-collection-progress-fixture.js'
import { observeCollectionExploration } from '../src/world-collection-exploration.js'
import { worldCollectionProgressValue } from '../src/world-collection-progress.js'
import { ErrorCode } from '../src/error-codes.js'

test('current resource repairs credit exact scene/area/type goals once after6102, including either of two matching facilities', () => {
    const f = worldCollectionProgressFixture('world-collection-exploration-current'),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        entry = (id) => f.state().exploration.mission_info.find((m) => m.exploration_id === id),
        map = (id) => f.state().exploration.map_info.find((m) => m.map_id === id)
    try {
        // Prerequisite/material checkpoint is supplied by the existing fixture;
        // each repair itself still goes through the real6526 producer and fees.
        const stub = structuredClone(f.state())
        stub.home.worldCollections = { 6: { collect_id: 6, build_id: 0 } }
        assert.equal(observeCollectionExploration(f.tables, stub, 1800000000), null)
        const foreignBuild = f.tables
            .get('home_building_collection')
            .find((b) => b.groupId === f.tables.find('home_collection_world', 30).groupId && b.level === 1)
        stub.home.worldCollections[6] = { collect_id: 6, build_id: foreignBuild.id, guid: 999 }
        const beforeInvalid = structuredClone(stub)
        assert.throws(
            () => observeCollectionExploration(f.tables, stub, 1800000000),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(stub, beforeInvalid)
        const before = f.state(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'CSProtoWorldExplorationSync') throw Error('resource-exploration-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => f.repair(6), /resource-exploration-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before, 'repair, materials and progress roll back together')
        const repaired = f.repair(6),
            progress = repaired.find((p) => p.id === 9125)
        assert.deepEqual(decode(progress).mission_info, [{ exploration_id: 100001201, num: 1, complete: true }])
        assert(repaired.findIndex((p) => p.id === 6102) < repaired.indexOf(progress))
        assert(repaired.indexOf(progress) < repaired.findIndex((p) => p.id === 6526))
        assert.equal(map(100).exp, 15)
        assert(!entry(101002203), 'another scene and area are not satisfied by this repair')
        assert(!f.repair(6).some((p) => p.id === 9125))
        f.repair(30)
        assert(entry(101002203).complete)
        assert.equal(map(101).exp, 15)
        assert(!f.repair(35).some((p) => p.id === 9125), 'second matching source is not a second goal completion')
        assert.equal(map(101).exp, 15)
        assert.equal(
            worldCollectionProgressValue(f.tables, f.state(), [13039, 0, 0, 0, 1]),
            3,
            'existing global progress still counts distinct repaired facilities',
        )
        const beforeRelog = structuredClone(f.state().exploration)
        const login = () => {
            const row = f.protocol.byName.get('CSProtoEnterGame')
            return f.game.dispatch(
                {},
                {
                    id: row.id,
                    seq: 900000,
                    payload: f.protocol.encode(row.req, { open_id: 'world-collection-exploration-current' }),
                },
            )
        }
        login()
        assert.deepEqual(f.state().exploration, beforeRelog)
        // Trusted old-save checkpoint: real repairs persist without progress.
        f.edit((state) => {
            state.exploration = { map_info: [], mission_info: [] }
        })
        const recovered = decode(login().find((p) => p.id === 9125))
        assert.equal(recovered.login, true)
        assert.equal(recovered.mission_info.length, 2)
        assert.equal(map(100).exp, 15)
        assert.equal(map(101).exp, 15)
        login()
        assert.equal(map(100).exp + map(101).exp, 30)
    } finally {
        f.store.close()
    }
})
