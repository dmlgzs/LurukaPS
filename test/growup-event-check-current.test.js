import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cult-archive-fixture.js'

test('10411 returns the captured native dice result once and10433 restores it without rerolling', () => {
    const f = fixture('native-event-check-current'),
        request = { activity_id: 60001, event_id: 1007, optional_id: 100701 }
    const checkpoint = () =>
        f.store.transact(f.session.id, 0, (s) => {
            const g = s.activities[60001].growup
            // Independent admitted step from official3121; no preceding chapter replay.
            Object.assign(g, {
                cur_stage: 2,
                cur_growup_trail_stage: 0,
                cur_cost_expedition_count: 2,
                event_datas: [{ event_id: 1007, cur_step: 70104, finish: false, duration: 999 }],
                cur_event_data: { activity_id: 60001, event_id: 1007, cur_step: 70104, event_option_infos: [] },
            })
            g.growup_train_attr.find((a) => a.attr_id === 101).attr_value = 276
        })
    const snapshot = () => ({
        state: structuredClone(f.state()),
        pending: structuredClone([...f.store.pending]),
        sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
    })
    try {
        f.start()
        checkpoint()
        f.game.rng = () => 2
        const entry = f.protocol.byName.get('CSProtoActivityGrowUpEventSelectReq'),
            frame = {
                id: entry.id,
                seq: 30000,
                payload: f.protocol.encode(entry.req, request),
            },
            before = snapshot(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === entry.rsp) throw Error('event-check-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.game.dispatch(f.session, frame), /event-check-codec/)
            assert.deepEqual(snapshot(), before)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.game.dispatch(f.session, frame),
            reply = f.decode(packets, 'CSProtoActivityGrowUpEventSelectReq')
        const expected = {
            roll: 3,
            attrBonus: 1,
            traitBonus: 0,
            totalBonus: 1,
            total: 4,
            optionId: 100701,
            difficulty: 4,
            success: true,
        }
        assert.equal(reply.is_identify_success, true)
        assert.deepEqual(reply.check_result, expected, 'actual current codec preserves camelCase inner fields')
        assert.deepEqual(f.g().last_check_result, expected)
        const settled = structuredClone(f.g())
        f.game.rng = () => {
            throw Error('dice must not reroll on replay or history lookup')
        }
        f.game.dispatch(f.session, frame)
        assert.deepEqual(f.g(), settled)
        const restored = f.decode(
            f.call('ActivityGrowUpEventInfoReq', { activity_id: 60001 }),
            'CSProtoActivityGrowUpEventInfoReq',
        )
        assert.deepEqual(restored.event_option_infos[0].check_result, expected)
        checkpoint()
        f.game.rng = () => 1
        const failed = f.decode(f.call('ActivityGrowUpEventSelectReq', request), 'CSProtoActivityGrowUpEventSelectReq')
        assert.equal(failed.is_identify_success, false)
        assert.deepEqual(failed.check_result, { ...expected, roll: 2, total: 3, success: false })
    } finally {
        f.store.close()
    }
})
