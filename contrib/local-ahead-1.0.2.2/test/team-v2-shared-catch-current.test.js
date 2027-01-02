import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { repairCaptureState } from '../src/handlers/pet-catch.js'

const cardId = 1000001
const decode = (name, packets) => {
    const entry = protocol.byName.get('CSProto' + name),
        packet = packets.find((row) => row.id === entry.id)
    assert(packet, name)
    return protocol.decode(entry.rsp, packet.payload)
}
function enter(f) {
    for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
    f.call(1, 'WorldObjInteract', {
        objs: [
            {
                obj: {
                    obj_id: f.compiled.stages[0].row.id,
                    complete: true,
                    state_data: { step: 1, complete: true },
                },
            },
        ],
    })
}
function fixture() {
    const f = sharedSceneFixture(),
        edit = (who, fn) => f.store.transact(f.id(who), 0, fn),
        run = () => f.runs.read(f.room().run_id),
        card = (who) =>
            edit(who, (s) => {
                s.player.sbag_infos.items = [{ itemid: cardId, itemnum: 10, itemtype: 3, guid: '600001' }]
            }),
        reserve = (who, param) => {
            const packets = f.call(who, 'CatchPetCard', { item_id: cardId, is_create: true, client_param: param }),
                entry = protocol.byName.get('CSProtoCatchPetCard'),
                row = packets.find((packet) => packet.id === entry.id)
            return protocol.decode(entry.rsp, row.payload).catch_key
        },
        items = (who) => edit(who, (s) => s.player.sbag_infos.items.map((row) => [row.itemid, row.itemnum]))
    return { ...f, edit, run, card, reserve, items }
}
// First entity of the active wave that the catch authority accepts.
function catchable(f) {
    for (const id of Object.keys(f.run().encounter.entities)) {
        try {
            const context = f.runs.catchContext(
                {
                    id: f.id(0),
                    state: f.state(0),
                    tables,
                    now: f.now(),
                    combatSessionId: f.sessions[0].token,
                },
                id,
            )
            if (context) return id
        } catch {
            // not in the active wave / already defeated
        }
    }
    assert.fail('the fixture needs one catchable shared enemy')
}

test('shared catch settles once in the team authority: personal receipt and pet, team retirement, peer notification', () => {
    const f = fixture()
    try {
        enter(f)
        f.game.rng = () => 0
        f.card(0)
        const enemy = catchable(f),
            before = f.state(0).pets.length,
            key = f.reserve(0, '71001'),
            packets = f.call(0, 'CatchPet', { tar_id: enemy, item_id: cardId, catch_key: key }),
            response = decode('CatchPet', packets),
            after = f.run()
        assert.equal(response.success, true)
        assert.equal(response.tar_id, enemy)
        assert.equal(f.state(0).pets.length, before + 1)
        const pet = f.state(0).pets.find((row) => row.guid === response.guid)
        assert(pet)
        assert.equal(f.state(0).petCaptureResults[enemy].guid, pet.guid)
        assert.equal(f.state(0).petCatchCards[key].state, 'used')
        assert.equal(after.encounter.entities[enemy].hp, 0)
        assert.equal(after.encounter.entities[enemy].alive_state, 1)
        assert.equal(after.encounter.entities[enemy].captured, true)
        assert.equal(after.encounter.captures[enemy].player_id, f.id(0))
        assert.equal(after.encounter.captures[enemy].guid, pet.guid)
        // Both private battle copies and both relation graphs are retired.
        for (const who of [0, 1]) {
            assert.equal(f.state(who).combat.entities[enemy].captured, true)
            const hatred = f.state(who).combat.hatred ?? { objects: {}, players: {} }
            assert(
                !Object.values(hatred.objects).some((row) => row.target_obj_ids?.includes(enemy)),
                'captured enemy must leave every member battle relation',
            )
        }
        const disappear = packets
            .filter((row) => row.id === protocol.byName.get('SCProtoObjDisappearNtf').id)
            .map((row) => ({
                ...protocol.decode(protocol.byName.get('SCProtoObjDisappearNtf').rsp, row.payload),
                recipient: row.recipient,
            }))
        assert(disappear.some((row) => row.agent_uid === enemy && row.recipient !== f.id(0)))
        // A second member cannot catch the same shared life again.
        f.card(1)
        const peerKey = f.reserve(1, '71002')
        assert.throws(
            () => f.call(1, 'CatchPet', { tar_id: enemy, item_id: cardId, catch_key: peerKey }),
            (error) => error.code === ErrorCode.CannotCatch,
        )
        assert.equal(f.state(1).pets.length, 0)
        // The refused reservation is refundable, never silently consumed.
        f.call(1, 'CatchPetCard', { item_id: cardId, is_create: false, catch_key: peerKey })
        assert.deepEqual(f.items(1), [[cardId, 10]])
        assert.deepEqual(f.items(0), [[cardId, 9]])
    } finally {
        f.close()
    }
})

test('shared catch probability reads the encounter HP, not a stale private battle copy', () => {
    const f = fixture()
    try {
        enter(f)
        const enemy = catchable(f),
            query = () =>
                decode('KiboCatchProbability', f.call(0, 'KiboCatchProbability', { cardId, objId: enemy }))
                    .probability,
            initial = query()
        f.edit(0, (s) => {
            s.combat.entities[enemy].hp = 1
        })
        assert.equal(query(), initial, 'a private entry snapshot must not decide catch difficulty')
        f.edit(0, (s) => {
            s.combat.entities[enemy].hp = s.combat.entities[enemy].max_hp
        })
        const hero = f.state(0).player.group_mgrs
                .find((row) => row.type === 1)
                .groups.find((row) => row.id === f.state(0).player.group_mgrs.find((x) => x.type === 1).cur_group)
                .control,
            stamp = String(f.now() * 1000 + 10)
        f.call(0, 'BattleInfoReduce', {
            base_time: stamp,
            uint64_dic: [hero, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
        })
        const damaged = f.run().encounter.entities[enemy]
        assert.equal(damaged.hp, damaged.max_hp - 1)
        assert(query() >= initial, 'lower shared HP cannot reduce the catch chance')
    } finally {
        f.close()
    }
})

test('a failed shared catch changes no encounter state and keeps its receipt consistent', () => {
    const f = fixture()
    try {
        enter(f)
        f.card(0)
        // Lowest current chance among the active wave keeps the roll below the
        // threshold deterministic; the formula never returns above 10000.
        let enemy = null,
            probability = 10000
        for (const id of Object.keys(f.run().encounter.entities)) {
            try {
                const value = decode(
                    'KiboCatchProbability',
                    f.call(0, 'KiboCatchProbability', { cardId, objId: id }),
                ).probability
                if (value > 0 && value < probability) {
                    enemy = id
                    probability = value
                }
            } catch {
                // not in the active wave
            }
        }
        assert(enemy && probability > 0 && probability < 10000)
        const before = structuredClone(f.run())
        f.game.rng = () => 9999
        const key = f.reserve(0, '71003'),
            response = decode('CatchPet', f.call(0, 'CatchPet', { tar_id: enemy, item_id: cardId, catch_key: key }))
        assert.equal(response.success, false)
        assert.equal(f.state(0).petCatchCards[key].state, 'failed')
        assert.equal(f.state(0).pets.length, 0)
        assert.equal(f.state(0).petCaptureResults?.[enemy], undefined)
        assert.deepEqual(f.run(), before)
    } finally {
        f.close()
    }
})

test('shared catch boundary and invalid requests never mutate the run', () => {
    const f = fixture()
    try {
        // Before the challenge marker the wave is not active.
        assert.throws(
            () =>
                f.runs.catchContext(
                    {
                        id: f.id(0),
                        state: f.state(0),
                        tables,
                        now: f.now(),
                        combatSessionId: f.sessions[0].token,
                    },
                    Object.keys(f.run().encounter.entities)[0],
                ),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        enter(f)
        f.card(0)
        const key = f.reserve(0, '71004'),
            before = structuredClone(f.run()),
            enemy = catchable(f)
        assert.throws(
            () => f.call(0, 'CatchPet', { tar_id: '0', item_id: cardId, catch_key: key }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.throws(
            () => f.call(0, 'CatchPet', { tar_id: enemy, item_id: cardId, catch_key: key + 1 }),
            /catch key|reservation/i,
        )
        assert.deepEqual(f.run(), before)
    } finally {
        f.close()
    }
})

test('capturing the last enemy of a shared wave advances the stage exactly once', () => {
    const f = fixture()
    try {
        enter(f)
        f.game.rng = () => 0
        f.card(0)
        const first = f.compiled.stages[1],
            ids = Object.keys(f.run().encounter.entities).filter(
                (id) => Number(BigInt(id) & 0xffffffffn) === first.row.id,
            ),
            before = f.run().encounter.stage_index
        assert(ids.length > 1)
        for (const [index, id] of ids.entries()) {
            const key = f.reserve(0, String(72000 + index)),
                response = decode('CatchPet', f.call(0, 'CatchPet', { tar_id: id, item_id: cardId, catch_key: key }))
            assert.equal(response.success, true)
            assert.equal(
                f.run().encounter.stage_index,
                index < ids.length - 1 ? before : f.compiled.stages[2].index,
                'the stage moves only when the last life is captured',
            )
        }
        const after = f.run()
        assert.notEqual(after.encounter.stage_index, before)
        assert(ids.every((id) => after.encounter.entities[id].hp === 0))
        assert.equal(after.encounter.control?.object_id, f.compiled.stages[2].row.id)
    } finally {
        f.close()
    }
})

test('a relogin keeps a settled shared capture and refunds only the unconsumed reservations', () => {
    const f = fixture()
    try {
        enter(f)
        f.game.rng = () => 0
        f.card(0)
        f.card(1)
        const enemy = catchable(f),
            key = f.reserve(0, '71005'),
            response = decode('CatchPet', f.call(0, 'CatchPet', { tar_id: enemy, item_id: cardId, catch_key: key })),
            peerKey = f.reserve(1, '71006')
        for (const who of [0, 1]) {
            f.sessions[who].entered = false
            f.call(who, 'EnterGame', { open_id: f.sessions[who].openId })
        }
        const after = f.run()
        assert.equal(after.encounter.captures[enemy].guid, response.guid)
        assert.equal(f.state(0).petCatchCards[key].state, 'used')
        assert(f.state(0).pets.some((row) => row.guid === response.guid))
        // The unconsumed reservation belongs to an interrupted throw.
        assert.equal(f.state(1).petCatchCards[peerKey].state, 'refunded')
        assert.deepEqual(f.items(1), [[cardId, 10]])
        // Login repair keeps the successful receipt.
        f.edit(0, (s) => repairCaptureState(tables, s, f.now()))
        assert(f.state(0).petCaptureResults[enemy])
        assert.equal(f.state(0).petCatchCards[key].state, 'used')
    } finally {
        f.close()
    }
})
