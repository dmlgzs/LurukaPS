import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'
import { ErrorCode } from '../src/error-codes.js'

test('6102 imported technology preserves a level-zero timestamp without unlocking the recipe', (t) => {
    const f = petModelFixture('capture-tech-source')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f
    const capture = readCapture(protocol, officialCapture(protocol, f.entryPackets).join('\n'))
    capture.login.find((r) => r.name === 'CSProtoEnterGame').data.data.basic_info.lv = 6
    const head = capture.homes.find((h) => h.home_level_new_base)
    const node = { subType: 10020, subLevel: 0, maxSubLevel: 1, lastTime: 1795703131, isOpened: false }
    head.technology = { point: 1, list: [{ type: 1, list: [node] }] }
    const openId = 'capture-tech-restore'
    const { uid, state } = captureState({ tables, game, capture, openId, now: 1800000000 })
    assert.equal(state.home.technology.levels[10020], undefined)
    f.store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const peer = {},
        call = (name, data) => f.call(name, data, peer)
    const decode = (frames, id) => protocol.decode(protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
    const find = (group) => group.list.find((r) => r.subType === node.subType)
    const home = decode(call('EnterGame', { open_id: openId }), 6102)
    assert.equal(home.technology.point, 1)
    assert.deepEqual(find(home.technology.list.find((r) => r.type === 1)), node)
    const query = () => find(decode(call('HomeTechnologyTypeInfo', { type: 1 }), 6204).info)
    assert.deepEqual(query(), node)
    const request = { type: 1, subType: 10020 }
    assert.throws(() => call('HomeTechnologyFirstOpen', request), { code: ErrorCode.HomeTechnologyLevelUnlock })
    call('HomeTechnologyLevelUp', request)
    const studied = query()
    assert.equal(studied.subLevel, 1)
    assert.equal(studied.lastTime, game.clock())
    assert.equal(studied.isOpened, false)
})
