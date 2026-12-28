import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { journeyLedger, journeyModel } from '../src/journey.js'
import { addItems } from '../src/inventory.js'
import {
    starterPetChoice,
    prepareStarterPetChoice,
    starterEchoReward,
    importStarterPetChoice,
    starterPetSync,
} from '../src/starter-pet-choice.js'
import { committedPlayer } from './helpers/committed-player.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { copyPlayerState } from '../src/player-copy.js'

test('captured 6517 selects only a uniquely marked original partner, without replaying the playable', () => {
    const tables = new Tables(configuration().tables)
    const make = () => ({
        player: { basic_info: { id: 17 } },
        pets: [1n, 2n].map((index) => ({
            guid: String((2n << 56n) | (index << 32n) | 17n),
            config_id: 500258,
            customized_id: 5002581,
            is_initial_partner: index === 2n,
        })),
    })
    const sync = { first_choose_pet: 5002581 },
        state = make()
    importStarterPetChoice(tables, state, [sync, sync])
    assert.equal(state.starterPetChoice.pet_guid, state.pets[1].guid)
    assert.equal(state.playableChoiceReceipts, undefined)
    const copied = copyPlayerState(null, state, 17, 42)
    const saved = starterPetChoice(tables, copied)
    assert.equal(saved.owner_id, 42)
    assert.equal(saved.pet_guid, copied.pets[1].guid)
    const item = { itemtype: 3, itemid: 441001, itemnum: 5 }
    assert.deepEqual(starterEchoReward(tables, copied, item), { ...item, itemid: 2200053 })
    const packet = starterPetSync(tables, copied, { pet_infos: { pets: copied.pets } })
    assert.equal(packet.first_choose_pet, sync.first_choose_pet)
    assert.deepEqual(
        packet.pet_infos.pets.map((x) => x.is_initial_partner),
        [false, true],
    )
    const evolved = make()
    evolved.pets[1].config_id = 500260
    importStarterPetChoice(tables, evolved, [sync])
    assert.deepEqual(starterPetChoice(tables, evolved), state.starterPetChoice)
    assert.equal(starterEchoReward(tables, evolved, item).itemid, 2200053)
    assert.equal(evolved.petEvolutionHistory, undefined)
    const other = make()
    other.pets[1].config_id = 500246
    importStarterPetChoice(tables, other, [sync])
    assert.equal(other.starterPetChoice, undefined)
    const ambiguous = make()
    importStarterPetChoice(tables, ambiguous, [sync, { first_choose_pet: 5002441 }])
    assert.equal(ambiguous.starterPetChoice, undefined)
    ambiguous.pets[0].is_initial_partner = true
    importStarterPetChoice(tables, ambiguous, [sync])
    assert.equal(ambiguous.starterPetChoice, undefined)
})

test('current initial choice persists its customized identity, syncs6517 and grants actual starter echoes instead of iconless placeholders', () => {
    const name = 'starter-echo-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-starter-echo-')), 'private.sqlite')
    let f = petModelFixture(name, file)
    const stock = (id) =>
        f
            .state()
            .player.sbag_infos.items.filter((r) => r.itemid === id)
            .reduce((n, r) => n + r.itemnum, 0)
    const decodePet = (packets) =>
        packets.filter((p) => p.id === 6517).map((p) => f.protocol.decode('SCPetInfoSync', p.payload))
    try {
        assert(
            decodePet(f.entryPackets).every((p) => p.first_choose_pet === undefined),
            'a new account has no guessed choice',
        )
        const graph = new TaskGraphs(f.tables).get(106010)
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted current choice-entry checkpoint, not a chapter replay.
            state.world.map_id = 100
            state.taskRecords = [106001, 106002, 106009].map((task_id) => ({ task_id, count: 1, time: 1 }))
            state.taskEpochs[106010] = 1
            state.tasks = [
                {
                    task_id: 106010,
                    nodes: [{ ...makeNode(graph, 151, state), client_before: true }],
                    finish_nodes: [3, 74, 78, 149, 82],
                    reward_nodes: [],
                    client_trace: true,
                },
            ]
        })
        f.call('PlayableStart', { u32: 60001 })
        const before = f.state(),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            disk = sql(),
            encode = f.protocol.encode,
            petSchema = f.protocol.byId.get(6517).rsp,
            request = { playId: 60001, is_step: true, finish_step: 1 }
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === petSchema) throw Error('starter-choice-sync-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('PlayableStep', request), /starter-choice-sync-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const selected = f.call('PlayableStep', request),
            reply = f.protocol.decode('SCPlayableStep', selected.find((p) => p.id === 9406).payload),
            reward = reply.rewards.rewards[0],
            witness = structuredClone(f.state().starterPetChoice)
        assert.equal(reward.itemtype, 30)
        assert.equal(reward.itemid, 5002581)
        assert.equal(witness.custom_id, reward.itemid)
        assert.equal(witness.pet_guid, reward.guid)
        assert.equal(witness.owner_id, f.session.id)
        assert.equal(witness.proof, 'accepted-fixed-choice')
        const relation = f.tables
            .get('game')
            .find((r) => r.title === 'ITEM_TYPE_441_PET_ITEM_RELATION')
            .value.split('|')
            .map((s) => s.split('#').map(Number))
            .find(([, custom]) => custom === reward.itemid)
        assert.equal(witness.echo_id, relation[0])
        assert(decodePet(selected).some((p) => p.first_choose_pet === reward.itemid))
        assert(
            decodePet(selected).some((p) =>
                p.pet_infos?.pets?.some((x) => x.guid === reward.guid && x.is_initial_partner),
            ),
        )
        assert(selected.findIndex((p) => p.id === 6517) < selected.findIndex((p) => p.id === 9406))
        assert.equal(committedPlayer(f.store, f.session.id).persisted.starterPetChoice.custom_id, reward.itemid)
        f.call('PlayableStep', request)
        assert.deepEqual(f.state().starterPetChoice, witness)
        f.call('PlayableStep', { playId: 60001, is_step: true, finish_step: 10 })
        f.call('PlayableFinish', { playId: 60001, score: 0, pos: {} })
        // Trusted already-completed first journey chapter, without replaying
        // its seven targets or weakening the production completion resolver.
        f.store.transact(f.session.id, 0, (state) => {
            const ledger = journeyLedger(state),
                model = journeyModel(f.tables),
                task = model.byTask.get(20000)
            for (const id of task.ids) {
                const target = model.byTarget.get(id)
                ledger.targets[id] = { value: target.targetParam, complete: true, claimed: true }
            }
        })
        const quantity = f.tables
            .find('journey_task', 20000)
            .taskReward.split('|')
            .map((s) => s.split('#').map(Number))
            .find(([type, id]) => type === 3 && f.tables.find('common_item', id)?.type === 441)[2]
        const echoBefore = stock(witness.echo_id),
            claim = { u32s: [20000] },
            stateBeforeClaim = f.state(),
            diskBeforeClaim = sql(),
            claimSchema = f.protocol.byName.get('CSProtoJourneyTaskFinish').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === claimSchema) throw Error('starter-echo-reward-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('JourneyTaskFinish', claim), /starter-echo-reward-codec/)
            assert.deepEqual(f.state(), stateBeforeClaim)
            assert.deepEqual(sql(), diskBeforeClaim)
        } finally {
            f.protocol.encode = encode
        }
        const awarded = f.call('JourneyTaskFinish', claim),
            actual = f.protocol.decode(
                claimSchema,
                awarded.find((p) => p.id === f.protocol.byName.get('CSProtoJourneyTaskFinish').id).payload,
            )
        assert(actual.rewards.some((r) => r.itemtype === 3 && r.itemid === witness.echo_id && r.itemnum === quantity))
        assert.equal(stock(witness.echo_id), echoBefore + quantity)
        assert.equal(stock(441001), 0)
        f.call('JourneyTaskFinish', claim)
        assert.equal(stock(witness.echo_id), echoBefore + quantity)
        const noReceipt = structuredClone(f.state())
        delete noReceipt.starterPetChoice
        delete noReceipt.playableChoiceReceipts
        prepareStarterPetChoice(f.tables, noReceipt)
        assert.equal(noReceipt.starterPetChoice, undefined, 'owning a starter pet is not a first-choice receipt')
        const future = structuredClone(f.state())
        future.starterPetChoice = { version: 2, future: true }
        const futureBefore = structuredClone(future)
        prepareStarterPetChoice(f.tables, future)
        assert.deepEqual(future, futureBefore)
        const placeholder = { itemtype: 3, itemid: 441001, itemnum: 5 }
        assert.deepEqual(starterEchoReward(f.tables, future, placeholder), placeholder)
        // The saved witness is independent of the currently owned profile:
        // release/evolution must not change the historical selected species.
        const noPet = structuredClone(f.state())
        noPet.pets = noPet.pets.filter((p) => p.guid !== witness.pet_guid)
        assert.equal(starterPetChoice(f.tables, noPet).custom_id, witness.custom_id)
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(f.state().starterPetChoice, witness)
        assert(decodePet(f.entryPackets).some((p) => p.first_choose_pet === witness.custom_id))
        // Explicit old-server checkpoint: same earned choice receipt/profile,
        // no new witness, and five still-owned placeholder units. Login repairs
        // representation only; it does not grant another chapter reward.
        f.store.transact(f.session.id, 0, (state) => {
            delete state.starterPetChoice
            addItems(state, [{ itemtype: 3, itemid: 441001, itemnum: 5 }])
        })
        const old = f.state(),
            oldEcho = stock(witness.echo_id),
            oldSql = sql(),
            enterSchema = f.protocol.byName.get('CSProtoEnterGame').rsp,
            encodeLogin = f.protocol.encode
        const unproven = structuredClone(old),
            ambiguous = structuredClone(old)
        delete unproven.playableChoiceReceipts
        const unprovenBefore = structuredClone(unproven)
        prepareStarterPetChoice(f.tables, unproven)
        assert.deepEqual(
            unproven,
            unprovenBefore,
            'owned placeholder and starter inventories alone do not authorize conversion',
        )
        ambiguous.playableChoiceReceipts['106010:2:60001'] = structuredClone(
            ambiguous.playableChoiceReceipts['106010:1:60001'],
        )
        const ambiguousBefore = structuredClone(ambiguous)
        prepareStarterPetChoice(f.tables, ambiguous)
        assert.deepEqual(
            ambiguous,
            ambiguousBefore,
            'multiple legacy receipts do not establish the first selected instance',
        )
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === enterSchema) throw Error('starter-echo-legacy-login-codec')
                return encodeLogin.call(this, type, ...args)
            }
            assert.throws(() => f.call('EnterGame', { open_id: name }, {}), /starter-echo-legacy-login-codec/)
            assert.deepEqual(f.state(), old)
            assert.deepEqual(sql(), oldSql)
        } finally {
            f.protocol.encode = encodeLogin
        }
        const migrated = f.call('EnterGame', { open_id: name }, {})
        assert.equal(f.state().starterPetChoice.proof, 'verified-legacy-choice')
        assert.equal(f.state().starterPetChoice.custom_id, witness.custom_id)
        assert.equal(stock(441001), 0)
        assert.equal(stock(witness.echo_id), oldEcho + 5)
        assert.deepEqual(f.state().journey.tasks, old.journey.tasks)
        assert.deepEqual(
            f.state().itemAcquisitionCounts,
            old.itemAcquisitionCounts,
            'replacing an already-owned entitlement does not add new acquisition history',
        )
        assert(decodePet(migrated).some((p) => p.first_choose_pet === witness.custom_id))
        assert(old.itemAcquisitionCounts['3:' + witness.echo_id] >= quantity)
        f.call('EnterGame', { open_id: name }, {})
        assert.equal(stock(witness.echo_id), oldEcho + 5)
    } finally {
        f.store.close()
    }
})
