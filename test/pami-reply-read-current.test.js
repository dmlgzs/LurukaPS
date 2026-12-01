import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

test('current accepted9972 implicitly acknowledges delivered unread text and preserves times across replay rollback and reconnect', () => {
    const f = petModelFixture('pami-reply-read-current'),
        { tables, protocol } = f,
        encode = protocol.encode,
        letter = tables.find('pami_letter_list', 12881),
        text = tables.find('pami_letter_text', letter.firstId),
        choice = tables.get('pami_letter_reply').find((r) => r.teamId === text.teamId && r.textId === 0),
        other = tables.get('pami_letter_reply').find((r) => r.teamId !== text.teamId && r.textId === 0),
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
                .mail_tab.flatMap((tab) => tab.contents)
                .find((l) => l.mail_id === letter.id)
        }
    try {
        assert(choice && other)
        f.store.transact(f.session.id, 0, (state) => {
            // Current ownership/system checkpoint, with no main-story replay.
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
        const delivered = wire(login()),
            receivedAt = delivered.reply[0].timestamp
        assert.equal(delivered.latest_read, false)
        const untouched = f.state()
        assert.throws(
            () => call('PamiMailChoose', { text_id: text.id, reply_id: other.id }),
            (e) => e.code === ErrorCode.PamiLetterReplyConfFail,
        )
        assert.deepEqual(f.state(), untouched, 'Invalid choices must not acknowledge the letter')
        now += 20
        const repliedAt = now,
            request = { text_id: text.id, reply_id: choice.id },
            before = f.state()
        protocol.encode = function (name, value) {
            if (name === sync.rsp) throw Error('Pami implicit-read rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => call('PamiMailChoose', request), /Pami implicit-read rollback/)
        protocol.encode = encode
        assert.deepEqual(f.state(), before)
        // No separate9971 precedes this valid reply, matching the current
        // ReqPamiMailReply method and its success callback's latestRead=true.
        const packets = call('PamiMailChoose', request),
            replied = wire(packets)
        assert.equal(replied.latest_read, true)
        assert.equal(saved().read_at, repliedAt)
        assert.equal(replied.reply[0].record, choice.id)
        assert.equal(replied.reply[0].timestamp, receivedAt)
        assert.equal(replied.reply[0].reply_timestamp, repliedAt)
        assert.equal(saved().completed_at, repliedAt)
        assert.equal(f.state().pamiMail.letters[12882].timestamp, repliedAt)
        assert(packets.findIndex((p) => p.id === 9972) < packets.findIndex((p) => p.id === sync.id))
        now += 60
        call('PamiMailChoose', request)
        assert.equal(saved().read_at, repliedAt)
        assert.equal(saved().completed_at, repliedAt)
        assert.equal(saved().reply[0].reply_timestamp, repliedAt)
        assert.equal(wire(login()).latest_read, true)
        f.store.flushPending()
        const persisted = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        ).pamiMail.letters[letter.id]
        assert.equal(persisted.latest_read, true)
        assert.equal(persisted.read_at, repliedAt)
        assert.equal(persisted.completed_at, repliedAt)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
