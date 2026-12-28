import test from 'node:test'
import assert from 'node:assert/strict'
import { ranchBonusFixture } from './ranch-bonus-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'

test('first precision station requires a real fixed assignment and retains its terminal receipt after cancellation', () => {
    const f = ranchBonusFixture('first-precise-station-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        row = f.tables.get('achievement').find((r) => r.finishCondition === '15025#1')
    try {
        assert(
            achievementCatalogue(f.tables).rules.get(row.id).supported,
            'HomePetStationFit must use the shared finish engine',
        )
        const id = f.pets[2],
            request = { block_id: 201, slot: 0, pet_guid: id, work_type: 2 }
        f.edit((s) => {
            const pet = s.pets.find((p) => p.guid === id)
            pet.labor_infos = [{ labor_id: 9, labor_grade: 1 }]
            pet.station_lock = true
            // An old optimistic nonterminal value is not a completion receipt.
            s.achievements.entries[row.id] = { value: 1, finishTime: 0, claimed: false }
        })
        f.relogin()
        assert.equal(state().pets.find((p) => p.guid === id).station_lock, true)
        assert.equal(
            state().achievements.entries[row.id].value,
            0,
            'an uncorroborated legacy flag is not station proof',
        )
        assert.equal(state().achievements.entries[row.id].finishTime, 0)
        const invalidBefore = structuredClone(state())
        assert.throws(
            () => f.call('RanchSetPetOption', { ...request, pet_guid: '999999' }),
            (e) => e.code === ErrorCode.PetNotExist,
        )
        assert.deepEqual(state(), invalidBefore)
        const before = structuredClone(state()),
            disk = sql(),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...rest) {
            if (type === notice && value.achievements.some((a) => a.id === row.id && a.count[0] === 1)) {
                intercepted = true
                throw Error('first-precise-station-codec')
            }
            return encode.call(this, type, value, ...rest)
        }
        assert.throws(() => f.call('RanchSetPetOption', request), /first-precise-station-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert(f.call('RanchSetPetOption', request).some((p) => p.id === 9900))
        const finished = structuredClone(state().achievements.entries[row.id])
        assert.equal(finished.value, 1)
        assert(BigInt(finished.finishTime) > 0n)
        f.call('RanchSetPetOption', request)
        assert.equal(state().home.ranches[201].harvest_pet, '0')
        assert.deepEqual(
            state().achievements.entries[row.id],
            finished,
            'cancelling work does not retract first-time completion',
        )
        f.call('AchievementReward', { u32: row.id })
        assert(state().achievements.entries[row.id].claimed)
        f.relogin()
        assert(state().achievements.entries[row.id].claimed)
        assert.equal(state().achievements.entries[row.id].finishTime, finished.finishTime)
        assert.equal(state().home.ranches[201].harvest_pet, '0')
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
