import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { petBoxCount } from '../src/pet-box-locks.js'

function read(f, packets, id) {
    const p = packets.find((packet) => packet.id === id)
    assert(p, 'expected ' + id)
    return f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload)
}

test('6558 keeps omitted settings and 6517 completes only the login snapshot', () => {
    const f = petModelFixture('box-setting-11')
    try {
        const snapshot = read(f, f.entryPackets, 6517)
        assert.equal(snapshot.full_begin, true)
        assert.equal(snapshot.full_end, true)
        const id = petBoxCount(f.tables)
        let session = f.session
        const relog = () => f.call('EnterGame', { open_id: f.name }, (session = {}))
        const change = (fields) => f.call('SetPetBoxSetting', { box_id: id, ...fields }, session)
        const name = Buffer.from('伙伴之家').toString('base64')
        const packets = change({ box_name: name, lock_operate: 1, special_flag: 4 })
        const ack = packets.findIndex((p) => p.id === 6558)
        assert(ack > packets.findIndex((p) => p.id === 6547))
        assert(ack > packets.findIndex((p) => p.id === 6517))
        const locks = read(f, packets, 6517)
        assert.deepEqual(locks.lock_box_id, [id])
        assert.equal(locks.full_end, undefined)
        assert.equal(locks.full_begin, undefined)
        assert.deepEqual(read(f, packets, 6547).box_infos, [{ id, box_name: name, special_flag: 4 }])
        const before = f.state()
        assert.throws(() => change({ lock_operate: 0, special_flag: 5 }), { code: ErrorCode.ParamError })
        assert.deepEqual(f.state().lockedPetBoxes, before.lockedPetBoxes)
        const nextName = Buffer.from('森林').toString('base64')
        f.call('PetBoxRename', { box_id: id, box_name: nextName })
        change({ special_flag: 2 })
        const login = relog()
        const row = read(f, login, 6547).box_infos.find((box) => box.id === id)
        assert.equal(row.special_flag, 2)
        assert.equal(row.box_name, nextName)
        assert.deepEqual(read(f, login, 6517).lock_box_id, [id])
        f.call('SetPetBoxSetting', { box_id: 1, special_flag: 3 }, session)
        const fresh = relog()
        assert.equal(read(f, fresh, 6547).box_infos.find((box) => box.id === 1).special_flag, 3)
        const cleared = change({ special_flag: 0, lock_operate: 0 })
        assert.equal(read(f, cleared, 6547).box_infos[0].special_flag, 0)
        // No wire field for an empty list. 1.1 removes the last lock in
        // the 6558 success callback. Locking it again must send 6517.
        assert.ok(cleared.some((packet) => packet.id === 6558))
        assert.deepEqual(f.state().lockedPetBoxes, [])
        const again = change({ lock_operate: 1 })
        assert.deepEqual(read(f, again, 6517).lock_box_id, [id])
        change({ lock_operate: 0 })
        const last = relog()
        assert.deepEqual(read(f, last, 6517).lock_box_id, [])
        assert.equal(read(f, last, 6547).box_infos.find((box) => box.id === id).special_flag, 0)
        assert.equal(f.state().pets.length, before.pets.length)
    } finally {
        f.store.close()
    }
})

test('6559 persists the complete display order while physical boxes, locks and pets stay put', () => {
    const f = petModelFixture('box-order-11')
    try {
        assert.ok(f.owned(500126))
        const count = petBoxCount(f.tables)
        const ids = Array.from({ length: count }, (_, i) => i + 1)
        const swapped = [...ids]
        swapped[0] = count
        swapped[count - 1] = 1
        const name = Buffer.from('森林').toString('base64')
        f.call('SetPetBoxSetting', { box_id: 1, box_name: name, special_flag: 4, lock_operate: 1 })
        const before = f.state()
        const sort = (box_ids) => f.call('SetPetBoxOrder', { box_ids })
        assert.throws(() => sort(ids.slice(1)), { code: ErrorCode.PetBoxNumLimimt })
        assert.throws(() => sort(ids.with(0, 2)), { code: ErrorCode.PetBoxIdIsExist })
        assert.throws(() => sort(ids.with(0, count + 1)), { code: ErrorCode.PetBoxNotExist })
        assert.deepEqual(f.state().petBoxes, before.petBoxes)
        const sorted = sort(swapped)
        assert.ok(sorted.some((p) => p.id === 6559))
        assert.ok(!sorted.some((p) => p.id === 6517 || p.id === 6572))
        const after = f.state()
        assert.deepEqual(after.pets, before.pets)
        assert.deepEqual(after.lockedPetBoxes, before.lockedPetBoxes)
        sort(swapped)
        assert.deepEqual(f.state().petBoxes, after.petBoxes)
        const login = f.call('EnterGame', { open_id: f.name }, {})
        const rows = read(f, login, 6547).box_infos
        assert.deepEqual(
            rows.find((r) => r.id === 1),
            { id: 1, box_name: name, special_flag: 4, display_pos: count },
        )
        assert.equal(rows.find((r) => r.id === count).display_pos, 1)
        const positions = new Map(rows.map((row) => [row.id, row.display_pos]))
        assert.deepEqual(
            ids.toSorted((a, b) => (positions.get(a) || a) - (positions.get(b) || b)),
            swapped,
        )
    } finally {
        f.store.close()
    }
})
