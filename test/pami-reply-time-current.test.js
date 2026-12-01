import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

test('current Pami9972 preserves text arrival time and publishes reply_timestamp across retry rollback and reconnect', () => {
    const f = petModelFixture('pami-reply-time-current'),
        { tables, protocol } = f,
        encode = protocol.encode,
        letter = tables.find('pami_letter_list', 12881),
        text = tables.find('pami_letter_text', letter.firstId),
        choice = tables.get('pami_letter_reply').find((r) => r.teamId === text.teamId && r.textId === 0),
        sync = protocol.byName.get('CSProtoPamiMailSync')
    let now = f.game.clock(),
        session = f.session
    f.game.clock = () => now
    const call = (name, request = {}) => f.call(name, request, session),
        login = () => {
            session = {}
            return call('EnterGame', { open_id: f.name, reconnect: true })
        },
        saved = () => f.state().pamiMail.letters[letter.id],
        wire = (packets) => {
            const packet = packets.find((p) => p.id === sync.id)
            assert(packet)
            return protocol
                .decode(sync.rsp, packet.payload)
                .mail_tab.flatMap((t) => t.contents)
                .find((l) => l.mail_id === letter.id)
        }
    try {
        assert(choice)
        assert.equal(letter.time, 0)
        assert.equal(text.time, 0)
        f.store.transact(f.session.id, 0, (state) => {
            // Current permanent-hero and system prerequisite checkpoint only;
            // do not replay the entire main story or grant unrelated systems.
            grantRewards(tables, state, [{ itemtype: 1, itemid: 112002, itemnum: 1 }])
            state.player.heros_info.heros.find((h) => h.conf_id === 112002 && !h.trail).favorability_lv = 9
            const category = tables.find(
                    'pami_letter_category',
                    tables.find('pami_letter_group', letter.groupId).categoryId,
                ),
                [kind, taskId, nodeId] = tables
                    .find('system_unlock', category.systemId)
                    .unlockCondi.split('#')
                    .map(Number)
            assert.equal(kind, 12045)
            const active = state.tasks.find((t) => t.task_id === taskId)
            if (active) active.finish_nodes = [...new Set([...(active.finish_nodes ?? []), nodeId])]
            else (state.taskRecords ??= []).push({ task_id: taskId, count: 1 })
        })
        const first = wire(login()),
            arrivedAt = first.reply[0].timestamp,
            sentAt = first.timestamp
        assert.equal(first.reply[0].record, 0)
        now += 10
        call('PamiMailRead', { u32: letter.id })
        now += 20
        const repliedAt = now,
            before = f.state(),
            row = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
        protocol.encode = function (name, value) {
            if (name === sync.rsp) throw Error('Pami reply-time codec rollback')
            return encode.call(this, name, value)
        }
        const request = { text_id: text.id, reply_id: choice.id }
        assert.throws(() => call('PamiMailChoose', request), /Pami reply-time codec rollback/)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            row,
        )
        const packets = call('PamiMailChoose', request),
            after = wire(packets)
        assert(packets.findIndex((p) => p.id === 9972) < packets.findIndex((p) => p.id === sync.id))
        assert.equal(after.timestamp, sentAt)
        assert.equal(after.reply[0].timestamp, arrivedAt)
        assert.equal(after.reply[0].reply_timestamp, repliedAt)
        assert.equal(after.reply[0].record, choice.id)
        assert.equal(
            saved().completed_at,
            repliedAt,
            'Next-letter completion remains based on the actual reply, not arrival or read',
        )
        const nextAt = f.state().pamiMail.letters[12882].timestamp
        assert.equal(nextAt, repliedAt)
        now += 60
        const repeated = wire(call('PamiMailChoose', request))
        assert.deepEqual(repeated.reply, after.reply)
        assert.equal(saved().completed_at, repliedAt)
        assert.equal(f.state().pamiMail.letters[12882].timestamp, nextAt)
        assert.deepEqual(wire(login()).reply, after.reply)
        f.store.flushPending()
        const persisted = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.equal(persisted.pamiMail.letters[letter.id].reply[0].timestamp, arrivedAt)
        assert.equal(persisted.pamiMail.letters[letter.id].reply[0].reply_timestamp, repliedAt)
        // Old v1 records conflated the two times. Preserve their stored value
        // and the native zero-field fallback instead of inventing history.
        f.store.transact(f.session.id, 0, (state) => {
            const record = state.pamiMail.letters[letter.id].reply[0]
            record.timestamp = repliedAt
            delete record.reply_timestamp
            state.pamiMail.revision++
        })
        const legacy = wire(login())
        assert.equal(legacy.reply[0].timestamp, repliedAt)
        assert.equal(legacy.reply[0].reply_timestamp ?? 0, 0)
        call('PamiMailChoose', request)
        assert.equal(saved().reply[0].timestamp, repliedAt)
        assert.equal(saved().reply[0].reply_timestamp, undefined)
        f.store.transact(f.session.id, 0, (state) => {
            state.pamiMail.letters[letter.id].reply[0].reply_timestamp = -1
        })
        assert.throws(
            () => call('PamiMailRead', { u32: letter.id }),
            (e) => e.code === ErrorCode.GameConfig,
        )
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
