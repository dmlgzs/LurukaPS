import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { petModelFixture } from './pet-model-fixture.js'

const bytes = (text) => Buffer.from(text).toString('base64')

test('6511 and 6521 publish the edited profile before the UI reads it, with current pet and box rename limits', () => {
    const f = petModelFixture('pet-profile-callback')
    try {
        const { guid } = f.owned(500126),
            fixed = f.owned(500072)
        const profile = (packets, ack) => {
            const frames = packets.filter((p) => [6517, 6547, 10006, ack].includes(p.id))
            assert.deepEqual(
                frames.map((p) => p.id),
                [6517, ack],
            )
            const rows = f.protocol.decode('SCPetInfoSync', frames[0].payload).pet_infos.pets
            assert.deepEqual(
                rows.map((p) => p.guid),
                [guid],
            )
            return rows[0]
        }
        const rename = (pet_name, id = guid) => f.call('PetChangeName', { guid: id, pet_name })
        const name = bytes('风灵12345abcde')
        assert.equal(profile(rename(name), 6511).pet_name, name)
        const lock = (lock_operate) => profile(f.call('PetLock', { guid, lock_operate }), 6521)
        const first = !f.state().pets.find((row) => row.guid === guid).is_lock
        assert.equal(lock(first).is_lock, first)
        assert.equal(lock(!first).is_lock, !first)
        f.call('PetBoxRename', { box_id: 1, box_name: bytes('123456') })
        const before = structuredClone(f.state())
        assert.throws(() => rename(bytes('风灵12345abcdef')), { code: ErrorCode.WorldSizeLimit })
        assert.throws(() => rename(bytes('123456')), { code: ErrorCode.InvalidNick })
        assert.throws(() => rename(bytes('乌尔'), fixed.guid), { code: ErrorCode.InvalidLogic })
        assert.throws(() => rename(bytes('P'), '0'), { code: ErrorCode.PetNotExist })
        assert.throws(() => f.call('PetBoxRename', { box_id: 1, box_name: bytes('一二三四五六七八') }), {
            code: ErrorCode.WorldSizeLimit,
        })
        assert.deepEqual(f.state(), before)
        const login = f.call('EnterGame', { open_id: f.name }, {})
        const row = f.protocol
            .decode('SCPetInfoSync', login.find((p) => p.id === 6517).payload)
            .pet_infos.pets.find((p) => p.guid === guid)
        assert.equal(row.pet_name, name)
        assert.equal(row.is_lock, !first)
    } finally {
        f.store.close()
    }
})
