import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { prepareCrisisKeys } from '../src/crisis-keys.js'

test('5001 capture restores weekly attempts and crisis keys from the recorded week once on first login', (t) => {
    const f = petModelFixture('weekly-period-source')
    t.after(() => f.store.close())
    const { game, protocol, tables, store } = f
    const monday = Date.parse('2027-01-25T04:00:00+08:00') / 1000
    let now = monday - 1
    game.clock = () => now
    const balances = (player) =>
        [104, 411, 412].map((id) => player.attr_infos.attrs.find((r) => r.attr_id === id)?.attr_val)
    const source = f.call('EnterGame', { open_id: f.name }, {})
    const schema = protocol.byId.get(5001).rsp
    const index = source.findIndex((p) => p.id === 5001)
    const entry = protocol.decode(schema, source[index].payload)
    for (const a of entry.data.attr_infos.attrs) if ([104, 411, 412].includes(a.attr_id)) a.attr_val = '0'
    source[index] = game.packet(5001, entry)
    const capture = readCapture(protocol, officialCapture(protocol, source).join('\n'))
    assert.deepEqual(capture.missing, [])
    const openId = 'weekly-period-copy'
    now = monday + 604800
    const { state, at, uid } = captureState({ tables, game, capture, openId, now })
    assert.equal(at, monday - 1)
    assert.deepEqual(balances(state.player), ['0', '0', '0'])
    const account = store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const saved = () => store.load(account.id).state
    const login = () => {
        const frames = f.call('EnterGame', { open_id: openId }, {})
        return balances(protocol.decode(schema, frames.find((p) => p.id === 5001).payload).data)
    }
    const encode = protocol.encode
    try {
        protocol.encode = function (type, ...args) {
            if (type === schema) throw Error('weekly-login-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(login, /weekly-login-codec/)
        assert.equal(saved().capturedDungeonQuotaAt, at)
        assert.deepEqual(balances(saved().player), ['0', '0', '0'])
    } finally {
        protocol.encode = encode
    }
    assert.deepEqual(login(), ['3', '10', '5'])
    assert.equal(saved().capturedDungeonQuotaAt, undefined)
    store.transact(account.id, 0, (s) => {
        for (const a of s.player.attr_infos.attrs)
            if ([104, 411, 412].includes(a.attr_id)) a.attr_val = String(Number(a.attr_val) - 1)
    })
    assert.deepEqual(login(), ['2', '9', '4'])
    const partial = { player: { attr_infos: { attrs: [{ attr_id: 412, attr_val: '8' }] } } }
    prepareCrisisKeys(tables, partial, now, at)
    assert.deepEqual(balances(partial.player), [undefined, '5', '8'])
})
