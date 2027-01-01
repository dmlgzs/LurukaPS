import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'

test('9412 capture applies only fresh bits to a known playable and never grants the reward again', (t) => {
    const f = petModelFixture('playable-capture')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const login = f.call('EnterGame', { open_id: f.name }, {})
    const sync = (data) => game.packet(9400, data)
    const notify = (play_id, reward_info) =>
        game.packet(9412, { play_id, reward_info, rewards: { rewards: [{ itemtype: 10, itemid: 10, itemnum: 999 }] } })
    const restore = (...extra) => {
        const frames = [...login, game.packet(9104, { map_id: 100, creator_id: f.session.id }), ...extra]
        const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
        assert.deepEqual(capture.missing, [])
        return captureState({ game, tables, capture, openId: 'playable-copy', now: 1800000000 }).state
    }
    const baseline = restore()
    const state = restore(
        sync({ finish: [{ play_id: 7, score: 1 }], step_flags: [{ play_id: 7, flag: '2' }] }),
        sync({
            all_sync: true,
            finish: [
                { play_id: 523, score: 3, reward_info: 2 },
                { play_id: 10146, score: 0 },
            ],
        }),
        notify(523, '4'),
        notify(523, '4'),
        notify(523, '4294967296'),
        notify(531, '2'),
        notify(10146, '2'),
        sync({ finish: [{ play_id: 523, score: 4 }], del_finish_plays: [10146] }),
    )
    assert.deepEqual(Object.keys(state.playableFinishes), ['523'])
    assert.equal(state.playableFinishes[523].reward_info, 6)
    assert.equal(state.playableFinishes[523].score, 4)
    assert.deepEqual(state.playableStageClaims, {})
    assert.equal(state.playableScoreClaims[10146], 2)
    assert.deepEqual(state.player.attr_infos, baseline.player.attr_infos)
    const restarted = restore(
        sync({ finish: [{ play_id: 10146, score: 0 }] }),
        notify(10146, '2'),
        sync({ del_finish_plays: [10146] }),
        sync({ finish: [{ play_id: 10146, score: 0, reward_info: 0 }] }),
    )
    assert.equal(restarted.playableFinishes[10146].reward_info, 2)
})
