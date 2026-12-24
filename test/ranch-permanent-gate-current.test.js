import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { createPets } from '../src/pets.js'
import { preparedSystemAccess } from '../src/system-access.js'
import { ErrorCode } from '../src/error-codes.js'

const config = configuration(),
    tables = new Tables(config.tables)
function fixture(legacy) {
    const store = new Store(':memory:'),
        protocol = new Protocol(config.base),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        account = 'ranch-permanent-current-' + legacy
    store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        if (legacy) delete state.starterProfile
        state.player.basic_info.lv = 5
        return state
    })
    let seq = 1
    const call = (name, request) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    const initial = call('EnterGame', { open_id: account })
    let pet
    store.transact(session.id, 0, (state) => {
        // Entry-only checkpoint: satisfy the independent block's level5 gate,
        // retain missing system171's original lv15/task prerequisite.
        state.tasks = []
        state.taskRecords ??= []
        Object.assign(state.world, tables.position(tables.find('world_borthpos', 10001)))
        state.combat = undefined
        pet = createPets(tables, state, 500001, 1)[0].guid
    })
    return { store, protocol, session, initial, call, pet, state: () => store.load(session.id).state }
}

test('current UI-open171 can manage its owned ranch worker without re-earning the source while block, physical-scene and locked-account gates remain', () => {
    const legacy = fixture(true),
        normal = fixture(false)
    const request = { block_id: 201, slot: 1, work_type: 1, pet_guid: legacy.pet }
    try {
        assert.equal(preparedSystemAccess(tables, legacy.state(), 171), true)
        assert(legacy.state().player.basic_info.lv < 15)
        assert(!legacy.state().taskRecords.some((r) => r.task_id === 106010 && r.count > 0))
        const before = legacy.store.load(legacy.session.id),
            encode = legacy.protocol.encode.bind(legacy.protocol),
            schema = legacy.protocol.byName.get('CSProtoHomeSync').rsp
        try {
            legacy.protocol.encode = (name, value) => {
                if (name === schema) throw Error('ranch permanent gate codec')
                return encode(name, value)
            }
            assert.throws(() => legacy.call('RanchSetPetOption', request), /ranch permanent gate codec/)
            assert.deepEqual(legacy.store.load(legacy.session.id), before)
        } finally {
            legacy.protocol.encode = encode
        }
        const packets = legacy.call('RanchSetPetOption', request),
            after = legacy.state()
        assert(packets.some((p) => p.id === legacy.protocol.byName.get('CSProtoHomeSync').id))
        assert.equal(after.home.ranches[201].product_pets[0].pet_guid, legacy.pet)
        assert.equal(after.pets.find((p) => p.guid === legacy.pet).work_status, 6)
        assert.deepEqual(after.home.ranches[201].drops, [])
        assert.deepEqual(after.systemUnlockProgress, before.state.systemUnlockProgress)
        assert.deepEqual(after.taskRecords, before.state.taskRecords)
        const assigned = legacy.store.load(legacy.session.id)
        assert.throws(
            () => legacy.call('RanchPetAutoGetReward', { block_id: 201, reward_guid: 1 }),
            (e) => e.code === ErrorCode.PlayerNotInHome,
        )
        assert.deepEqual(legacy.store.load(legacy.session.id), assigned)
        legacy.store.transact(legacy.session.id, 0, (state) => {
            state.player.basic_info.lv = 1
        })
        const lowLevel = legacy.store.load(legacy.session.id)
        assert.throws(
            () => legacy.call('RanchSetPetOption', request),
            (e) => e.code === ErrorCode.HomeRanchSysLock,
        )
        assert.deepEqual(legacy.store.load(legacy.session.id), lowLevel)
        assert.equal(preparedSystemAccess(tables, normal.state(), 171), false)
        const locked = normal.store.load(normal.session.id)
        assert.throws(
            () => normal.call('RanchSetPetOption', { ...request, pet_guid: normal.pet }),
            (e) => e.code === ErrorCode.SystemLock,
        )
        assert.deepEqual(normal.store.load(normal.session.id), locked)
    } finally {
        legacy.store.close()
        normal.store.close()
    }
})
