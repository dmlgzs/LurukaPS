import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import {
    petPuzzleJourneyProgressRule,
    petPuzzleJourneyProgressValue,
    petPuzzleProgressValue,
} from '../src/pet-puzzle-progress.js'
import { journeyModel, observeJourney, journeyValue } from '../src/journey.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'

test('13110 ignores locked events, migrates only active progress and splits a batch at the next unlock', (t) => {
    const f = petModelFixture('puzzle-stage-resume')
    t.after(() => f.store.close())
    const s = structuredClone(f.state()),
        now = 1800000000,
        model = journeyModel(f.tables)
    const goals = [3070301, 3070302, 3070303, 3070304]
    const pet = f.tables.get('pet').find((row) => String(row.element).split('|').includes('4'))
    const origins = [300067, 300068, 300408, 300409]
    const add = () => {
        const ledger = (s.petPuzzleProgress ??= { version: 1, revision: 0, facts: {} })
        const objectId = origins[ledger.revision++]
        const { row, spawner } = new WorldObjectCatalog(f.tables).object(100, objectId)
        ledger.facts['world:100:' + objectId] = {
            kind: 'world',
            mapId: 100,
            objectId,
            blueprint: row.blueprint || spawner.blueprint,
            attribute: 4,
            petGuid: '500001',
            configId: pet.id,
            scope: 'owned',
            time: now,
        }
    }
    const observe = () => observeJourney(f.tables, s, [13110], now)
    const values = () => goals.map((id) => journeyValue(f.tables, s, model.byTarget.get(id)))
    add()
    observe()
    assert.deepEqual(values(), [0, 0, 0, 0])
    s.journey.tasks[20000] = { complete: true, claimed: true }
    observe()
    assert.deepEqual(values(), [0, 0, 0, 0])
    // Legacy save: first claimed, second active, hidden targets prefilled.
    delete s.journey.puzzleCountedThrough
    s.journey.targets[3070301] = { value: 1, complete: true, claimed: true }
    for (const id of goals.slice(1)) s.journey.targets[id] = { value: 4, complete: false, claimed: false }
    observe()
    assert.deepEqual(values(), [1, 4, 0, 0])
    assert(s.journey.targets[3070301].claimed)
    add()
    add()
    observe()
    assert.deepEqual(values(), [1, 5, 1, 0])
    assert(s.journey.targets[3070302].complete)
    assert.deepEqual(observe(), [])
    assert.equal(petPuzzleProgressValue(f.tables, s, [12048, 0, 0, 20]), 3)
})

test('actual9133 completes only the unlocked journey stage atomically and retains12048 progress', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-puzzle-journey-')),
        file = path.join(dir, 'runtime.sqlite'),
        f = petModelFixture('pet-puzzle-journey-current', file),
        world = new WorldObjectCatalog(f.tables),
        location = world.object(100, 400244),
        petRow = f.tables
            .get('pet')
            .find(
                (r) =>
                    r.IsCatch === 1 &&
                    String(r.element).split('|').includes('1') &&
                    petModelEligibility(f.tables, r.id).eligible,
            ),
        goals = [3070301, 3070302, 3070303, 3070304],
        model = journeyModel(f.tables),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let closed = false,
        coldStore
    try {
        assert(petRow)
        assert(goals.every((id) => model.byTarget.get(id).supported))
        assert(!petPuzzleJourneyProgressRule([13110, 100, 0, 1]))
        assert(!petPuzzleJourneyProgressRule([13110, 0, 1, 1]))
        const pet = f.owned(petRow.id)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.journey.tasks[20000] = { complete: true, claimed: true }
            s.world.map_id = 100
            s.world.pos = location.pos
        })
        const request = {
            obj: { obj_id: location.row.id, complete: false, state_data: { step: 1, complete: true } },
            ext_context: { ext_type: 1, ext_uint32_1: 1, ext_uint64_1: pet.guid },
        }
        f.call('WorldObjInteract', { objs: [request] })
        assert.equal(
            petPuzzleJourneyProgressValue(f.tables, f.state(), [13110, 0, 0, 1]),
            0,
            'an intermediate solved state is not full root completion',
        )
        assert.equal(f.state().journey.targets[3070301].complete, false)
        request.obj.complete = true
        f.store.transact(f.session.id, 0, () => {}, { defer: true, fork: (base) => ({ ...base }) })
        const before = f.state(),
            saved = sql(),
            pending = f.store.pending.get(f.session.id),
            borrowed = structuredClone(pending.state),
            encode = f.protocol.encode
        f.protocol.encode = function (type, data) {
            if (type === f.protocol.byId.get(11880).rsp) throw Error('puzzle-journey-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => f.call('WorldObjInteract', { objs: [request] }), /puzzle-journey-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(pending.state, borrowed)
        const packets = f.call('WorldObjInteract', { objs: [request] }),
            index = packets.findIndex((p) => p.id === 11880)
        assert(
            index >= 0 && index < packets.findIndex((p) => p.id === 9133),
            'goal publication precedes actual empty interaction ACK',
        )
        const sync = f.protocol.decode(f.protocol.byId.get(11880).rsp, packets[index].payload)
        for (const id of goals) {
            const target = sync.journey_target.find((r) => r.target_id === id)
            const expected = id === 3070301 ? 1 : 0
            if (id === 3070301 || id === 3070302) assert(target)
            if (target) assert.equal(target.target_progress[0].condition_val, expected)
            assert.equal(f.state().journey.targets[id].value, expected)
            assert.equal(f.state().journey.targets[id].complete, id === 3070301)
        }
        assert.equal(
            petPuzzleProgressValue(f.tables, f.state(), [12048, 0, 0, 20]),
            1,
            'existing achievement consumer remains compatible',
        )
        const roots = structuredClone(f.state().petPuzzleProgress),
            revision = f.state().journey.targetRevision,
            player = structuredClone(f.state().player)
        f.call('WorldObjInteract', { objs: [request] })
        assert.deepEqual(f.state().petPuzzleProgress, roots)
        assert.equal(f.state().journey.targetRevision, revision)
        assert.deepEqual(f.state().player, player)
        f.store.close()
        closed = true
        coldStore = new Store(file)
        const game = new Game(f.protocol, coldStore, f.tables, { clock: () => 1800000000 }),
            session = {},
            enter = f.protocol.byName.get('CSProtoEnterGame')
        game.dispatch(session, { id: enter.id, seq: 1, payload: f.protocol.encode(enter.req, { open_id: f.name }) })
        const restored = coldStore.load(session.id).state
        assert.deepEqual(restored.petPuzzleProgress, roots)
        assert.equal(restored.journey.targets[3070301].complete, true)
        assert.equal(restored.journey.targets[3070302].value, 0)
        assert.equal(restored.journey.puzzleCountedThrough, 1)
    } finally {
        if (!closed) f.store.close()
        coldStore?.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
