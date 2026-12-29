import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { petFavorConstant } from '../src/pet-favor.js'
import { ErrorCode } from '../src/error-codes.js'

test('6534 publishes daily caress source 164 once, preserves fruit and resets the cap next day', () => {
    const f = petModelFixture('caress-source-current')
    const { store, protocol, session, tables } = f
    let now = f.game.clock()
    f.game.clock = () => now
    try {
        const pet = f.owned(500001)
        const sync = protocol.byName.get('CSProtoPetInfoSync')
        const read = (packets) =>
            protocol
                .decode(sync.rsp, packets.find((p) => p.id === sync.id).payload)
                .pet_infos.pets.find((p) => p.guid === pet.guid)
        const caress = (who = session) => f.call('PetCaress', { u64: pet.guid }, who)
        const gained = (frames) =>
            protocol.decode(protocol.byId.get(6534).rsp, frames.find((p) => p.id === 6534).payload).favor_exp_add
        const cap = petFavorConstant(tables, 'PET_FAVORABILITY_FONDLE_MAX')
        const record = () => f.call('PetCaressCount', { u64: pet.guid })
        assert.throws(record, { code: ErrorCode.PlayerNotInHome })
        assert.throws(() => caress(), { code: ErrorCode.PlayerNotInHome })
        f.call('EnterHome', { creator_id: session.id })
        store.transact(session.id, 0, (s) => {
            s.pets.find((p) => p.guid === pet.guid).type = 2
        })
        const invalid = f.state()
        assert.throws(record, { code: ErrorCode.PetNotExist })
        assert.throws(() => caress(), { code: ErrorCode.PetNotExist })
        assert.deepEqual(f.state(), invalid)
        store.transact(session.id, 0, (s) => {
            s.pets.find((p) => p.guid === pet.guid).type = 1
        })
        const prior = f.state()
        const notification = record()
        assert(notification.some((p) => p.id === 6555))
        assert.deepEqual(f.state().pets, prior.pets)
        const first = caress()
        assert(first.findIndex((p) => p.id === sync.id) < first.findIndex((p) => p.id === 6534))
        assert.equal(gained(first), cap)
        assert.deepEqual(read(first).daily_favor_val, [{ source_type: 164, favor_val: cap }])
        assert.equal(read(first).kibo_comprehension.length, 6)
        assert.equal(gained(caress()), 0)
        record()
        assert.equal(f.state().petCaressProgress.consecutive, 2)
        assert.equal(f.state().pets.find((p) => p.guid === pet.guid).daily_favor_count, cap)
        store.transact(session.id, now, (s) => {
            const saved = s.pets.find((p) => p.guid === pet.guid)
            saved.daily_favor_val = [
                { source_type: 4, favor_val: 20 },
                { source_type: 162, favor_val: 8 },
                { source_type: 164, favor_val: cap - 20 },
            ]
            saved.daily_favor_count = cap + 8
        })
        const next = {}
        const rejoin = read(f.call('EnterGame', { open_id: f.name }, next))
        assert.deepEqual(rejoin.daily_favor_val, [
            { source_type: 164, favor_val: cap },
            { source_type: 162, favor_val: 8 },
        ])
        assert.equal(rejoin.daily_favor_count, cap + 8)
        assert.equal(gained(caress(next)), 0)
        now += 86400
        const reset = caress(next)
        assert.equal(gained(reset), cap)
        assert.deepEqual(read(reset).daily_favor_val, [{ source_type: 164, favor_val: cap }])
    } finally {
        store.close()
    }
})
