import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { addItems } from '../src/inventory.js'
import { journeyLedger, journeyModel } from '../src/journey.js'
import { reconcilePetChoiceReceiptGroup } from '../src/pet-choice-receipt-group.js'
import { prepareStarterPetChoice } from '../src/starter-pet-choice.js'
import { committedPlayer } from './helpers/committed-player.js'

test('legacy selected starter survives retired choice runtime and repairs existing and future journey echoes once', () => {
    const f = petModelFixture('starter-echo-retired-choice-run')
    const stock = (id) =>
        f
            .state()
            .player.sbag_infos.items.filter((row) => row.itemid === id)
            .reduce((n, row) => n + row.itemnum, 0)
    try {
        const play = f.tables.find('playable', 60001)
        const step = 3,
            previousGroup = 56
        const drop = Number(
            play.stepRewards
                .split('|')
                .find((token) => Number(token.split('#')[0]) === step)
                .split('#')[1],
        )
        const source = f.tables.get('drop').filter((row) => row.dropId === drop)
        assert.equal(source.length, 1)
        assert.equal(source[0].type, 30)
        const custom = f.tables.find('pet_customized', source[0].itemId)
        const currentGroup = f.tables.get('pet_rank').find((row) => row.petId === custom.petId).petGroup
        assert.notEqual(currentGroup, previousGroup)
        const [echo] = f.tables
            .get('game')
            .find((row) => row.title === 'ITEM_TYPE_441_PET_ITEM_RELATION')
            .value.split('|')
            .map((token) => token.split('#').map(Number))
            .find(([, id]) => id === custom.id)
        const receiptKey = '106010:1:60001'
        let guid
        f.store.transact(f.session.id, 0, (state) => {
            qualifyCurrentCombatWorld(f.tables, state)
            state.player.basic_info.lv = Math.max(state.player.basic_info.lv, 20)
            const reward = grantRewards(f.tables, state, [{ itemtype: 30, itemid: custom.id, itemnum: 1 }])[0]
            guid = reward.guid
            state.taskEpochs[106010] = 1
            state.taskPetChoices = { 106010: previousGroup }
            state.playableChoiceReceipts = {
                [receiptKey]: { step, drop_id: drop, pet_guid: guid, pet_group: previousGroup },
            }
            state.playableFinishes = {
                60001: {
                    play_id: 60001,
                    map_id: 100,
                    score: 0,
                    reward_info: 0,
                    selected_pet_group: previousGroup,
                    selected_pet_guid: guid,
                    finished_at: 1790000000,
                },
            }
            state.playableRuns = {} // A later playable has already retired this transient choice run.
            delete state.starterPetChoice
            addItems(state, [{ itemtype: 3, itemid: 441001, itemnum: 5 }])
            const model = journeyModel(f.tables),
                ledger = journeyLedger(state)
            for (const taskId of [20000, 20001])
                for (const id of model.byTask.get(taskId).ids)
                    ledger.targets[id] = { value: model.byTarget.get(id).targetParam, complete: true, claimed: true }
            ledger.tasks[20000] = { complete: true, claimed: true }
        })
        const old = f.state()
        // Missing original pet or contradictory retained facts cannot choose
        // an echo from the historical numeric group or today's inventory.
        for (const damage of [
            (state) => {
                state.pets = state.pets.filter((row) => row.guid !== guid)
            },
            (state) => {
                state.playableFinishes[60001].selected_pet_guid = '999'
            },
            (state) => {
                state.playableChoiceReceipts[receiptKey].drop_id = 1
            },
            (state) => {
                state.playableChoiceReceipts['106010:2:60001'] = structuredClone(
                    state.playableChoiceReceipts[receiptKey],
                )
            },
        ]) {
            const invalid = structuredClone(old)
            damage(invalid)
            const before = structuredClone(invalid)
            assert.equal(reconcilePetChoiceReceiptGroup(f.tables, invalid), false)
            prepareStarterPetChoice(f.tables, invalid)
            assert.deepEqual(invalid, before)
        }
        const encode = f.protocol.encode,
            entry = f.protocol.byName.get('CSProtoEnterGame')
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === entry.rsp) throw Error('retired-choice-login-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('EnterGame', { open_id: f.name }, {}), /retired-choice-login-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), old)
        const packets = f.call('EnterGame', { open_id: f.name }, {})
        const state = f.state()
        assert.equal(state.starterPetChoice.custom_id, custom.id)
        assert.equal(state.starterPetChoice.echo_id, echo)
        assert.equal(state.starterPetChoice.pet_guid, guid)
        assert.equal(state.starterPetChoice.proof, 'verified-legacy-choice')
        assert.equal(state.playableChoiceReceipts[receiptKey].pet_group, currentGroup)
        assert.equal(state.taskPetChoices[106010], currentGroup)
        assert.equal(state.playableFinishes[60001].selected_pet_group, currentGroup)
        assert.equal(state.playableRuns[60001], undefined, 'do not recreate the retired runtime')
        assert.equal(stock(441001), 0)
        assert.equal(stock(echo), 5)
        assert.deepEqual(state.journey.tasks, old.journey.tasks)
        assert.deepEqual(state.itemAcquisitionCounts, old.itemAcquisitionCounts)
        assert(
            packets
                .filter((packet) => packet.id === 6517)
                .some(
                    (packet) =>
                        f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload).first_choose_pet ===
                        custom.id,
                ),
        )
        assert.equal(committedPlayer(f.store, f.session.id).persisted.starterPetChoice.custom_id, custom.id)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(stock(echo), 5)
        f.call('JourneyTaskFinish', { u32s: [20000] })
        assert.equal(stock(echo), 5, 'the previously claimed chapter is not granted again')
        const quantity = parseRewards(f.tables.find('journey_task', 20001).taskReward).find(
            (row) => row.itemid === 441001,
        ).itemnum
        const awarded = f.call('JourneyTaskFinish', { u32s: [20001] })
        const claim = f.protocol.byName.get('CSProtoJourneyTaskFinish')
        const rewards = f.protocol.decode(claim.rsp, awarded.find((packet) => packet.id === claim.id).payload).rewards
        assert(rewards.some((row) => row.itemid === echo && row.itemnum === quantity))
        assert(!rewards.some((row) => row.itemid === 441001))
        assert.equal(stock(echo), 5 + quantity)
        f.call('JourneyTaskFinish', { u32s: [20001] })
        assert.equal(stock(echo), 5 + quantity)
    } finally {
        f.store.close()
    }
})
