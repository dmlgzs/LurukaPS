import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'
import { creditDuelAreaExperience } from '../src/kibo-duel-area-levels.js'

test('10740 import merges area changes and 10752 accepts an omitted first-level receipt exactly once', (t) => {
    const f = petModelFixture('duel-area-import')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const frames = f.entryPackets.filter((p) => p.id !== 10740)
    frames.push(
        game.packet(10740, {
            records: [{ id: 501, star: 0, success_time: '80' }],
            area_infos: [
                { id: 1, exp: 30, lvl: 1 },
                { id: 2, exp: 0, lvl: 1 },
            ],
        }),
    )
    frames.push(
        game.packet(10740, {
            records: [{ id: 1003, star: 0, success_time: '77' }],
            area_infos: [{ id: 2, exp: 20, lvl: 2, got_lvl_reward: [2] }],
        }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    // Match the missing repeated field in 20261215214826, line 45.
    const first = capture.login.find((r) => r.name === 'CSProtoKiboDuelGroupInfoSync')
    delete first.data.area_infos[0].got_lvl_reward
    const { state } = captureState({ tables, game, capture, openId: 'duelcopy', now: game.clock() })
    assert.equal(state.kiboDuelRecords[501].success_time, '80')
    assert.equal(state.kiboDuelRecords[1003].success_time, '77')
    assert.deepEqual(state.kiboDuelAreas[1].got_lvl_reward, [1])
    assert.deepEqual(state.kiboDuelAreas[2].got_lvl_reward, [1, 2])
    f.store.transact(f.session.id, 0, (s) => {
        s.kiboDuelAreas = state.kiboDuelAreas
        // Exercise the earlier imported format, without a login migration.
        delete s.kiboDuelAreas[1].got_lvl_reward
        creditDuelAreaExperience(tables, s, 501, 120)
    })
    const claim = (area) => {
        const ps = f.call('KiboDuelGetAreaReward', { area, lvl: 2 })
        return protocol.decode(protocol.byId.get(10752).rsp, ps.find((p) => p.id === 10752).payload).rewards
    }
    const before = f.state()
    assert.deepEqual(claim(2), [])
    assert(claim(1).some((item) => item.itemtype === 30 && item.itemid === 5000831))
    assert.deepEqual(claim(1), [])
    assert.equal(f.state().player.basic_info.diamond, before.player.basic_info.diamond + 100)
    assert.equal(f.state().pets.length, before.pets.length + 1)
    assert.deepEqual(f.state().kiboDuelAreas[1].got_lvl_reward, [1, 2])
    f.store.transact(f.session.id, 0, (s) => {
        s.kiboDuelAreas[1].got_lvl_reward = '2'
    })
    assert.throws(() => claim(1), { code: ErrorCode.GameConfig })
})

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
