import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { savedWorldObjectSnapshot } from '../src/saved-world-objects.js'

test('legacy static receipts cannot poison current map actors, while current receipts and explicit dynamic objects remain intact', () => {
    const f = petModelFixture('saved-world-origin'),
        id = 400173,
        catalog = new WorldObjectCatalog(f.tables),
        current = catalog.object(200, id),
        old = {
            obj_id: id,
            active: false,
            complete: true,
            pos: { x: 5100, y: 2014, z: -1718 },
            state_data: { step: 4, complete: true, children: [{ step: 7 }] },
            claims: {
                complete: true,
                finalDrop_v2: true,
                'step:1': true,
                'step:2': true,
                'step:3': true,
                'step:4': true,
            },
        },
        keptId = 400172,
        dynamicId = 900000001,
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        assert.equal(current.row.spawnerId, 50030)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            delete s.starterProfile // Explicit markerless historical save fixture.
            delete s.systemUnlockProgress
            delete s.normalStarterAvatar
            s.worldObjects = {
                ['200:' + id]: structuredClone(old),
                '200:200001': { obj_id: 200001, complete: true, active: false, claims: { complete: true } },
                ['200:' + keptId]: {
                    obj_id: keptId,
                    active: true,
                    complete: false,
                    pos: catalog.object(200, keptId).pos,
                    state_data: { step: 1 },
                },
                ['200:' + dynamicId]: {
                    obj_id: dynamicId,
                    active: true,
                    complete: false,
                    pos: current.pos,
                    expand_data: { dynamic_obj: { spawner_id: 50030, expand_id: 0 } },
                },
            }
        })
        const original = structuredClone(f.state())
        const encode = f.protocol.encode.bind(f.protocol),
            loginType = f.protocol.byName.get('CSProtoEnterGame').rsp
        try {
            f.protocol.encode = (type, value) => {
                if (type === loginType) throw Error('legacy-world-login-encode')
                return encode(type, value)
            }
            assert.throws(() => f.call('EnterGame', { open_id: f.name }, {}), /legacy-world-login-encode/)
            assert.deepEqual(f.state(), original, 'failed login must roll origin archival back with the player state')
        } finally {
            f.protocol.encode = encode
        }
        f.call('EnterGame', { open_id: f.name }, {})
        const snapshot = f
            .call('EnterWorldMap', { map_id: 200, point_id: 20001 })
            .filter((p) => p.id === 9103)
            .map(decode)
            .find((p) => p.cmd === 256)
        assert(
            !snapshot.map_info.objs.some((obj) => obj.obj_id === 200001),
            'unknown static IDs cannot be parsed by current ServerMap',
        )
        assert(
            !snapshot.map_info.objs.some((obj) => obj.obj_id === id),
            'an archived old actor is not the current actor state',
        )
        assert(snapshot.map_info.objs.some((obj) => obj.obj_id === keptId && obj.active))
        assert(
            snapshot.map_info.objs.some(
                (obj) => obj.obj_id === dynamicId && obj.expand_data.dynamic_obj.spawner_id === 50030,
            ),
        )
        const archive = f.state().compatibilityDiagnostics.legacyWorldObjects,
            entry = Object.values(archive).find((row) => row.record.obj_id === id)
        assert.deepEqual(entry.record, old)
        assert.equal(
            f.state().worldObjects['200:200001'].complete,
            true,
            'unsupported unknown history remains preserved',
        )
        assert.deepEqual(f.state().worldObjects['200:' + keptId], original.worldObjects['200:' + keptId])
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pos = current.pos
        })
        const request = { objs: [{ obj: { obj_id: id, complete: true, state_data: { step: 4, complete: true } } }] },
            first = f.call('WorldObjInteract', request).find((p) => p.id === 9133)
        assert(
            decode(first).objs[0].rewards.rewards.length > 0,
            'new actor is collectable despite its archived old namesake',
        )
        const paid = structuredClone(f.state().player)
        assert.deepEqual(
            decode(f.call('WorldObjInteract', request).find((p) => p.id === 9133)).objs[0].rewards.rewards,
            [],
        )
        assert.deepEqual(f.state().player, paid)
        assert.deepEqual(f.state().worldObjects['200:' + id].pos, current.pos)
        const nowCurrent = structuredClone(f.state().worldObjects['200:' + id])
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().compatibilityDiagnostics.legacyWorldObjects, archive)
        assert.deepEqual(
            f.state().worldObjects['200:' + id],
            nowCurrent,
            'a later current receipt is not archived as historical',
        )
    } finally {
        f.store.close()
    }
})

test('normal current saves keep their recorded world state and missing declared current tables are not treated as retired content', () => {
    const f = petModelFixture('current-world-origin'),
        id = 7000876,
        location = new WorldObjectCatalog(f.tables).object(100, id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.starterProfile.clientVersion = '9.8.7'
            s.worldObjects = {
                // Keep the current login's generated portal records. Removing
                // them here would exercise portal reconstruction on re-entry.
                ...s.worldObjects,
                ['100:' + id]: {
                    obj_id: id,
                    active: false,
                    complete: true,
                    pos: location.pos,
                    state_data: { step: 1, complete: true },
                    claims: { complete: true },
                },
            }
        })
        const before = structuredClone(f.state().worldObjects)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().worldObjects, before)
        assert.equal(f.state().compatibilityDiagnostics?.legacyWorldObjects, undefined)
        const wire = savedWorldObjectSnapshot(f.tables, f.state(), 100)
        assert.equal(wire.find((row) => row.obj_id === id).complete, true)
        assert.deepEqual(wire.find((row) => row.obj_id === id).pos, location.pos)
        const damaged = Object.create(f.tables)
        damaged.get = (name) => {
            if (name === 'worldmap_100')
                throw Object.assign(new Error('Declared current worldmap missing'), { code: 'ENOENT' })
            return f.tables.get(name)
        }
        assert.throws(() => savedWorldObjectSnapshot(damaged, f.state(), 100), /Declared current worldmap missing/)
    } finally {
        f.store.close()
    }
})
