import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { petPuzzleProgressValue } from '../src/pet-puzzle-progress.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'

test('current puzzle root records explicit elemental context once while retaining a previously accepted retired world fact', () => {
    const f = petModelFixture('current-puzzle-source'),
        world = new WorldObjectCatalog(f.tables),
        location = world.object(100, 400244),
        petRow = f.tables
            .get('pet')
            .find(
                (row) =>
                    row.IsCatch === 1 &&
                    String(row.element).split('|').includes('1') &&
                    petModelEligibility(f.tables, row.id).eligible,
            ),
        count = () => petPuzzleProgressValue(f.tables, f.state(), [12048, 0, 0, 20])
    try {
        assert(petRow)
        f.call('GMCommand', modelCommand('give', [5, petRow.id, 1]))
        const pet = f.state().pets.find((row) => row.config_id === petRow.id)
        const legacyPet = f.owned(500024)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = location.pos
        })
        const request = {
            obj: { obj_id: location.row.id, complete: false, state_data: { step: 1, complete: true } },
            ext_context: { ext_type: 1, ext_uint32_1: 1, ext_uint64_1: pet.guid },
        }
        f.call('WorldObjInteract', { objs: [request] })
        assert.equal(count(), 0, 'solved state alone is not the accepted full root completion')
        request.obj.complete = true
        const beforeClaim = structuredClone(f.state()),
            encode = f.protocol.encode.bind(f.protocol),
            responseType = f.protocol.byId.get(9133).rsp
        try {
            f.protocol.encode = (type, value) => {
                if (type === responseType) throw Error('current-puzzle-ack')
                return encode(type, value)
            }
            assert.throws(() => f.call('WorldObjInteract', { objs: [request] }), /current-puzzle-ack/)
            assert.deepEqual(f.state(), beforeClaim)
        } finally {
            f.protocol.encode = encode
        }
        f.call('WorldObjInteract', { objs: [request] })
        assert.equal(count(), 1, 'the actual current root and marked context must count')
        assert.equal(f.state().petPuzzleProgress.facts['world:100:400244'].attribute, 1)
        const ledger = structuredClone(f.state().petPuzzleProgress),
            player = structuredClone(f.state().player)
        f.call('WorldObjInteract', { objs: [request] })
        assert.deepEqual(f.state().petPuzzleProgress, ledger)
        assert.deepEqual(f.state().player, player)
        // A previously accepted CBT3 world receipt, not a new completion or a
        // claim that this retired world object should still exist in1.0.
        f.store.transact(f.session.id, 0, (s) => {
            const current = s.petPuzzleProgress.facts['world:100:400244']
            s.petPuzzleProgress = {
                version: 1,
                revision: 3,
                facts: {
                    ...s.petPuzzleProgress.facts,
                    'world:100:200333': {
                        ...current,
                        objectId: 200333,
                        blueprint: 300045,
                        attribute: 4,
                        configId: 500024,
                        petGuid: legacyPet.guid,
                    },
                    'playable:10011': {
                        kind: 'playable',
                        mapId: 610,
                        playId: 10011,
                        petGuid: pet.guid,
                        configId: petRow.id,
                        attribute: 1,
                        scope: 'owned',
                        time: 1799999998,
                    },
                },
            }
        })
        assert.equal(count(), 3)
        const before = structuredClone(f.state().petPuzzleProgress)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().petPuzzleProgress, before)
        assert.equal(f.tables.find('playable', 10011), undefined)
        assert.throws(() => f.call('PlayableStart', { u32: 10011 }))
        assert.deepEqual(
            f.state().petPuzzleProgress,
            before,
            'historical receipts cannot authorize new retired playables',
        )
    } finally {
        f.store.close()
    }
})
