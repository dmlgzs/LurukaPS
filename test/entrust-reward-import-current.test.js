import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { readCapture, CaptureError } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'
import { ErrorCode } from '../src/error-codes.js'

function fixture(t) {
    const f = petModelFixture('claimed-training-stars')
    t.after(() => f.store.close())
    const install = (entrust) =>
        f.store.transact(f.session.id, 0, (state) => {
            state.entrust = entrust
            state.teachingRecords = [201, 301, 101]
        })
    const wallet = () => f.state().player.basic_info.diamond
    const claim = (...reward_id_list) => f.call('EntrustStarReward', { reward_id_list })
    return { ...f, install, wallet, claim }
}
test('9001 captured duration stays separate from the 9516 completion timestamp and does not imply a chest payment', (t) => {
    const f = fixture(t),
        { tables, game, protocol } = f
    const frames = f.entryPackets.filter((p) => p.id !== 9001 && p.id !== 9516)
    frames.push(
        game.packet(9516, {
            data: [
                { entrust_id: 8, entrust_star: 3, entrust_start_bit: 7, success_time: '1796745151', group_id: 1 },
                { entrust_id: 7, entrust_star: 1, entrust_start_bit: 1, success_time: '1796745111', group_id: 1 },
            ],
        }),
    )
    frames.push(game.packet(9001, { infos: [{ ins_id: 3690, success_time: '65', ins_star: 7, first_reward: false }] }))
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const { state } = captureState({ tables, game, capture, openId: 'imported-commission-time', now: game.clock() })
    f.install(state.entrust)
    const login = f.call('EnterGame', { open_id: f.name }, {})
    const data = (id) => protocol.decode(protocol.byId.get(id).rsp, login.find((p) => p.id === id).payload)
    const infos = data(9001).infos
    assert.deepEqual(
        infos.map((row) => row.ins_id).sort((a, b) => a - b),
        [3600, 3690],
    )
    const saved = infos.find((r) => r.ins_id === 3690)
    assert.equal(saved.success_time, '65')
    assert.equal(saved.first_reward, false)
    assert.equal(infos.find((r) => r.ins_id === 3600).success_time, undefined)
    assert.equal(data(9516).data.find((r) => r.entrust_id === 8).success_time, '1796745151')
})
const paid = (reward_id, reward_time) => ({ reward_id, reward_time })
test('9517 import uses each reward identity across pushes and preserves only positive claim times', (t) => {
    const f = fixture(t),
        { game, tables, protocol } = f
    const fromCapture = (...chunks) => {
        const packets = f.entryPackets.filter((p) => p.id !== 9517)
        for (const data of chunks) packets.push(game.packet(9517, { data }))
        const capture = readCapture(protocol, officialCapture(protocol, packets).join('\n'))
        assert.deepEqual(capture.missing, [])
        return captureState({ tables, game, capture, openId: 'imported-training-stars', now: game.clock() }).state
            .entrust
    }
    const a = paid(3101, 1770000000),
        b = paid(3201, 1770000001)
    const entrust = fromCapture([a, b], [b, paid(3301, 0)])
    assert.deepEqual(entrust.starRewards, { 3101: a, 3201: b })
    f.install(entrust)
    const before = f.wallet()
    f.claim(3101, 3201, 3301)
    assert.equal(f.wallet() - before, 5)
    assert.deepEqual(f.state().entrust.starRewards, { 3101: a, 3201: b, 3301: paid(3301, game.clock()) })
    f.claim(3101, 3201, 3301)
    assert.equal(f.wallet() - before, 5)
    assert.throws(() => fromCapture([{ reward_time: 123 }]), CaptureError)
})
test('9515 recovers the surviving legacy receipt without paying it again or accepting unrelated bad keys', (t) => {
    const f = fixture(t)
    const saved = paid(3201, 1770000001)
    f.install({ records: {}, starRewards: { undefined: saved } })
    const before = f.wallet()
    f.claim(3101, 3201)
    assert.equal(f.wallet() - before, 5)
    assert.deepEqual(f.state().entrust.starRewards, { 3101: paid(3101, f.game.clock()), 3201: saved })
    f.install({ records: {}, starRewards: { 3101: saved } })
    assert.throws(() => f.claim(3301), { code: ErrorCode.GameConfig })
    assert.equal(f.wallet() - before, 5)
})
