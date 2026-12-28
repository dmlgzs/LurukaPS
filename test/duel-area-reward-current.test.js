import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('10752 publishes the new pet before its reward, commits once and preserves the area receipt on login', () => {
    const f = petModelFixture('area-reward-current')
    const claim = (area = 1, lvl = 2) => f.call('KiboDuelGetAreaReward', { area, lvl })
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    try {
        assert.throws(() => claim(99), { code: ErrorCode.KiboDuelAreaNotExist })
        assert.throws(() => claim(), { code: ErrorCode.KiboDuelAreaLvl })
        f.store.transact(f.session.id, 0, (s) => {
            s.kiboDuelAreas = { 1: { id: 1, lvl: 2, exp: 0, got_lvl_reward: [1] } }
        })
        const before = f.state()
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === this.byId.get(10752).rsp) throw Error('area-reward-encode')
                return encode.call(this, name, ...args)
            }
            assert.throws(() => claim(), /area-reward-encode/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.protocol.encode = encode
        }
        const packets = claim()
        const ack = packets.findIndex((p) => p.id === 10752)
        const reward = read(packets, 10752)[0]
        const pet = reward.rewards.find((r) => r.itemtype === 30)
        assert.equal(pet.itemid, 5000831)
        assert.equal(reward.src, 117)
        const updates = packets.slice(0, ack)
        assert(
            read(updates, 6517).some((p) =>
                p.pet_infos.pets.some((row) => row.guid === pet.guid && row.config_id === 500083),
            ),
        )
        assert(
            read(updates, 10740).some((p) =>
                p.area_infos.some((row) => row.id === 1 && row.got_lvl_reward.includes(2)),
            ),
        )
        const profiles = read(updates, 5008)
        assert.equal(profiles.filter((p) => p.basic_info).length, 1)
        assert(profiles.some((p) => p.basic_info?.diamond === before.player.basic_info.diamond + 100))
        assert(profiles.some((p) => p.sbag_infos?.items.some((item) => item.itemid === 1000007)))
        assert.equal(f.state().pets.length, before.pets.length + 1)
        assert.deepEqual(read(claim(), 10752)[0].rewards, [])
        const login = f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(read(login, 10740)[0].area_infos.find((row) => row.id === 1).got_lvl_reward, [1, 2])
        assert.equal(f.state().player.basic_info.diamond, before.player.basic_info.diamond + 100)
        assert.equal(f.state().pets.length, before.pets.length + 1)
    } finally {
        f.store.close()
    }
})
