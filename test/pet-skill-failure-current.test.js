import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { petAbilityDecay, skillFailureRate } from '../src/pet-ability-decay.js'
import { permanentPetGuid } from '../src/pet-guid.js'

test('11150 and growth share the current level-difference index without sharing the rate or level', () => {
    const f = petModelFixture('suppression-columns')
    try {
        const s = f.state(),
            force = Number(s.player.attr_infos.attrs.find((a) => a.attr_id === 22).attr_val)
        const pet = { original_type: 1, lv: force + 10, suppress_lv: force + 4 }
        assert.equal(petAbilityDecay(f.tables, s, pet), 8000)
        assert.equal(skillFailureRate(f.tables, s, pet), 1000)
        pet.suppress_lv = pet.lv
        assert.equal(skillFailureRate(f.tables, s, pet), 9000)
        const broken = { player: { attr_infos: { attrs: [{ attr_id: 22, attr_val: 'invalid' }] } } }
        assert.throws(() => skillFailureRate(f.tables, broken, pet), { code: ErrorCode.GameConfig })
        const query = (id) => f.call('SkillFailVec', { unit_id: id })
        assert.throws(() => query(permanentPetGuid(f.session.id, 100)), { code: ErrorCode.PetNotExist })
        assert.throws(() => query(String((9n << 56n) | 1n)), { code: ErrorCode.TrialPetNotExist })
        assert.deepEqual(f.state(), s)
    } finally {
        f.store.close()
    }
})

test('current owned pet failure queries return asynchronous success or fresh bounded batches with rollback and cold login', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-skill-failure-current-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'pet-skill-failure-current'
    let f = petModelFixture(name, file),
        draws = 0
    const state = () => f.state(),
        decode = (packets) =>
            f.protocol.decode(f.protocol.byId.get(11151).rsp, packets.find((p) => p.id === 11151).payload),
        query = (guid) => f.call('SkillFailVec', { unit_id: guid }),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    const transact = f.store.transact
    let transactions = 0
    f.store.transact = function (id, message, apply, options) {
        if (message === f.protocol.byName.get('CSProtoSkillFailVec').id) {
            transactions++
            // The roll only matters to this connection: a reconnect always
            // draws a new one. It joins the ordinary combat flush.
            assert.equal(options.defer, true)
        }
        return transact.call(this, id, message, apply, options)
    }
    try {
        assert.equal(state().starterProfile.mode, 'normal')
        assert.equal(state().pets.length, 0)
        f.call('GMCommand', modelCommand('give', [5, 500024, 1]))
        const pet = state().pets[0],
            force = Number(state().player.attr_infos.attrs.find((r) => r.attr_id === 22).attr_val),
            row = f.tables.get('pet_level_decay').find((r) => r.bossSkillFail > 0 && r.bossSkillFail < 10000)
        assert(Number.isSafeInteger(force) && force > 0)
        assert(row)
        f.game.rng = (maximum) => (maximum === 10000 ? (draws++ % 2 ? 9999 : 0) : 0)
        const initialState = structuredClone(state())
        const initial = query(pet.guid)
        assert(!initial.some((p) => p.id === 11150), 'one-way11150 is answered through11151, not a fake ACK')
        assert.equal(decode(initial).success, true)
        assert.deepEqual(decode(initial).fail_vec, [])
        assert.deepEqual(decode(query(pet.guid)), decode(initial))
        assert.equal(transactions, 0, 'certain success does not fork combat or store a random batch')
        assert.deepEqual(state(), initialState)
        assert.equal(draws, 0)
        f.store.transact(f.session.id, 0, (s) => {
            // Valid pre-existing suppression checkpoint for the retained local
            // rate model. This is not proof of the official capture producer.
            const target = s.pets.find((p) => p.guid === pet.guid)
            target.suppress_lv = force + row.lvDif
            target.original_type = 1
            s.petRevision++
        })
        const before = state(),
            saved = disk(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, data) {
            if (type === f.protocol.byId.get(11151).rsp) throw new Error('pet fail vector codec failure')
            return encode.call(this, type, data)
        }
        assert.throws(() => query(pet.guid), /pet fail vector codec failure/)
        f.protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        assert.equal(draws, 32)
        const first = decode(query(pet.guid)),
            firstKey = state().petSkillRolls[pet.guid].request_key
        assert.equal(first.success, false)
        assert.equal(first.fail_vec.length, 32, 'retained local batch policy, not a recovered official batch size')
        assert.deepEqual(
            first.fail_vec,
            Array.from({ length: 32 }, (_, i) => i % 2 === 0),
        )
        assert.equal(state().petSkillRolls[pet.guid].rate, row.bossSkillFail)
        assert.equal(draws, 64)
        // A new client request after consuming its queue must not be mistaken
        // for the previous request solely because the payload is identical.
        const next = decode(query(pet.guid))
        assert.equal(next.fail_vec.length, 32)
        assert.notEqual(state().petSkillRolls[pet.guid].request_key, firstKey)
        assert.equal(draws, 96)
        const stable = state(),
            stored = disk()
        assert.throws(() => query('18446744073709551615'), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(state(), stable)
        assert.deepEqual(disk(), stored)
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === pet.guid).suppress_lv = force
            s.petRevision++
        })
        assert.equal(decode(query(pet.guid)).success, true)
        assert.deepEqual(state().petSkillRolls[pet.guid].fail_vec, [])
        const afterClear = transactions
        assert.equal(decode(query(pet.guid)).success, true)
        assert.equal(transactions, afterClear, 'the previous batch only needs clearing once')
        assert.equal(draws, 96)
        f.store.close()
        f = petModelFixture(name, file)
        assert.equal(decode(query(pet.guid)).success, true)
        assert.equal(state().pets.length, 1)
    } finally {
        f.store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
