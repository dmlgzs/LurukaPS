import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { isQueryDraft } from '../src/query-draft.js'

test('small report policies retain durable publication, rollback and independent account drafts', () => {
    const f = petModelFixture('small-report-transactions'),
        transact = f.store.transact,
        encode = f.protocol.encode,
        names = ['GamePause', 'WorldTimeSync'],
        selected = new Set(names.map((name) => f.protocol.byName.get('CSProto' + name).id))
    let retained,
        calls = 0
    f.store.transact = function (id, message, apply, options) {
        if (selected.has(message)) {
            assert.equal(options.asyncCommit, false, 'borrowing a draft cannot enable background publication')
            if (this.layoutVersion === 5) assert.equal(options.local, true)
            const run = apply
            apply = (state, tx) => {
                if (this.layoutVersion === 5) assert(isQueryDraft(state))
                retained = state
                calls++
                return run(state, tx)
            }
        }
        return transact.call(this, id, message, apply, options)
    }
    try {
        f.call('GamePause', { operate: true, game_time: '1000' })
        const paused = f.state()
        assert.equal(paused.world.pause.operate, true)
        assert.equal(committedPlayer(f.store, f.session.id).persisted.world.pause.operate, true)
        retained.world.pause.operate = false
        assert.equal(f.state().world.pause.operate, true, 'an escaped private draft cannot edit the committed account')
        const stored = committedPlayer(f.store, f.session.id)
        f.protocol.encode = function (name, value) {
            if (name === f.protocol.byName.get('CSProtoGamePause').rsp) throw Error('pause output failed')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('GamePause', { operate: false, game_time: '1001' }), /pause output failed/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), paused)
        assert.deepEqual(committedPlayer(f.store, f.session.id), stored)
        f.call('WorldTimeSync', { world_time: 2001 })
        assert.equal(committedPlayer(f.store, f.session.id).persisted.player.basic_info.world_time, 2001)
        const peer = {}
        f.call('EnterGame', { open_id: 'small-report-transactions-peer' }, peer)
        f.call('GamePause', { operate: false, game_time: '2000' }, peer)
        assert.equal(f.state().world.pause.operate, true)
        assert.equal(f.store.load(peer.id).state.world.pause.operate, false)
        assert.equal(calls, 4)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
