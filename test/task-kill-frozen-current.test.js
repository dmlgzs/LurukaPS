import test from 'node:test'
import assert from 'node:assert/strict'
import { story600004Fixture, sceneBoss } from './story-600004-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { committedPlayer } from './helpers/committed-player.js'
import { mutableTaskEvents } from '../src/task-event-state.js'
import { readDraftField } from '../src/query-draft.js'

test('10705 final hit detaches the v5 task receipt map, counts once and rolls back HP and progress on codec failure', () => {
    const f = story600004Fixture('task-kill-frozen-current')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const def = enemyDefinition(f.tables, s, sceneBoss)
            s.combat.entities[sceneBoss] = { ...def, uuid: sceneBoss, hp: 26, alive_state: 0 }
        })
        const hero = f.state().player.heros_info.heros[0].guid,
            request = {
                base_time: '1800000000001',
                uint64_dic: [hero, sceneBoss],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -26, dmg_inc_id: 1 } }],
            },
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        const id = f.protocol.byName.get('CSProtoBattleInfoReduce').id,
            handler = f.game.handlers.get(id)
        let checkedBorrow = false
        f.game.handlers.set(id, (c, r) => {
            if (!checkedBorrow) {
                assert(
                    !Object.isExtensible(readDraftField(c.state, 'taskEvents')),
                    'reproduce the immutable production combat view',
                )
                checkedBorrow = true
            }
            return handler(c, r)
        })
        f.protocol.encode = function (type, value, ...args) {
            if (type === f.protocol.byName.get('CSProtoObjBattleInfoSync').rsp) throw Error('frozen-kill-codec')
            return encode.call(this, type, value, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', request), /frozen-kill-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        f.call('BattleInfoReduce', request)
        assert.equal(f.state().combat.entities[sceneBoss].hp, 0)
        assert.equal(f.progress(), 1)
        assert.equal(f.state().taskEvents['600004:0:2:0'], 1)
        f.call('BattleInfoReduce', request)
        assert.equal(f.progress(), 1)
        f.store.flushPending()
        assert.equal(committedPlayer(f.store, f.session.id).persisted.taskEvents['600004:1:2:0'], 1)
    } finally {
        f.store.close()
    }
})

test('task event writers reuse one private map and never write through a frozen published directory', () => {
    const published = Object.freeze({ '600004:0:2:0': 1 }),
        state = { taskEvents: published }
    const map = mutableTaskEvents(state)
    map['600004:1:2:0'] = 1
    assert.equal(mutableTaskEvents(state), map)
    map['600004:1:2:0'] = 2
    assert.deepEqual(published, { '600004:0:2:0': 1 })
    assert.equal(state.taskEvents['600004:1:2:0'], 2)
})
