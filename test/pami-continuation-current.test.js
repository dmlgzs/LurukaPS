import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('current9972 appends only the chosen configured continuation and keeps unread times replay rollback and relog authoritative', () => {
    const f = petModelFixture('pami-continuation-current'),
        { tables, protocol } = f,
        encode = protocol.encode,
        sync = protocol.byName.get('CSProtoPamiMailSync'),
        letter = tables.find('pami_letter_list', 30201),
        source = tables.find('pami_letter_text', letter.firstId),
        choice = tables.get('pami_letter_reply').find((row) => row.teamId === source.teamId),
        continuation = tables.find('pami_letter_text', choice.textId),
        branchLetter = tables.find('pami_letter_list', 30301),
        branchText = tables.find('pami_letter_text', branchLetter.firstId),
        branches = tables.get('pami_letter_reply').filter((row) => row.teamId === branchText.teamId)
    let now = f.game.clock(),
        session = f.session
    f.game.clock = () => now
    const call = (name, data = {}) => f.call(name, data, session),
        login = () => {
            session = {}
            return call('EnterGame', { open_id: f.name, reconnect: true })
        },
        saved = (id = letter.id) => f.state().pamiMail.letters[id],
        wire = (packets, id = letter.id) => {
            const packet = packets.find((row) => row.id === sync.id)
            assert(packet)
            return protocol
                .decode(sync.rsp, packet.payload)
                .mail_tab.flatMap((tab) => tab.contents)
                .find((row) => row.mail_id === id)
        },
        disk = () => f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state
    try {
        assert.equal(continuation.letterId, letter.id)
        assert.equal(continuation.time, 0)
        assert.equal(continuation.jumpId, 40006)
        assert.equal(branches.length, 2)
        f.store.transact(f.session.id, 0, (state) => {
            // A real already-delivered current letter checkpoint matching the
            // reported request, not a fabricated activity or main-story replay.
            const category = tables.find(
                    'pami_letter_category',
                    tables.find('pami_letter_group', letter.groupId).categoryId,
                ),
                [kind, taskId] = tables.find('system_unlock', category.systemId).unlockCondi.split('#').map(Number)
            assert.equal(kind, 12045)
            ;(state.taskRecords ??= []).push({ task_id: taskId, count: 1 })
            for (const row of [letter, branchLetter])
                state.pamiMail.letters[row.id] = {
                    mail_id: row.id,
                    hero_id: '0',
                    timestamp: now - 60,
                    latest_read: false,
                    reply: [{ text_id: row.firstId, record: 0, timestamp: now - 60 }],
                    reward: [],
                    args: [],
                }
            state.pamiMail.revision++
        })
        login()
        const initial = saved()
        const untouched = f.state()
        assert.throws(
            () => call('PamiMailChoose', { text_id: source.id, reply_id: branches[0].id }),
            (e) => e.code === ErrorCode.PamiLetterReplyConfFail,
        )
        assert.throws(
            () => call('PamiMailReward', { u32: continuation.id }),
            (e) => e.code === ErrorCode.PamiLetterNotFound,
        )
        assert.deepEqual(f.state(), untouched)
        const request = { text_id: source.id, reply_id: choice.id },
            beforeSql = disk(),
            pending = f.store.pending.get(f.session.id)
        protocol.encode = function (type, value, ...rest) {
            if (type === sync.rsp) throw Error('Pami continuation codec')
            return encode.call(this, type, value, ...rest)
        }
        assert.throws(() => call('PamiMailChoose', request), /Pami continuation codec/)
        protocol.encode = encode
        assert.deepEqual(f.state(), untouched)
        assert.equal(disk(), beforeSql)
        assert.equal(f.store.pending.get(f.session.id), pending)
        const packets = call('PamiMailChoose', request),
            delivered = wire(packets)
        assert(packets.findIndex((row) => row.id === 9972) < packets.findIndex((row) => row.id === sync.id))
        assert.equal(delivered.reply.length, 2)
        assert.deepEqual(delivered.reply, [
            { text_id: source.id, record: choice.id, timestamp: initial.reply[0].timestamp, reply_timestamp: now },
            { text_id: continuation.id, record: 0, timestamp: now },
        ])
        assert.equal(delivered.timestamp, initial.timestamp)
        assert.equal(delivered.latest_read, false, 'The old source reply cannot read the newly delivered continuation')
        assert.equal(
            saved().completed_at,
            undefined,
            'A jump-only nonterminal text must not become a completed conversation',
        )
        const committed = saved()
        now += 30
        call('PamiMailChoose', request)
        assert.deepEqual(saved(), committed, 'Retry never appends or reads the next text or resets its time')
        assert.deepEqual(wire(login()), delivered)
        assert.throws(
            () => call('PamiMailReward', { u32: continuation.id }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        const read = wire(call('PamiMailRead', { u32: letter.id }))
        assert.equal(read.latest_read, true)
        assert.equal(saved().read_at, now)
        call('PamiMailChoose', request)
        assert.equal(saved().read_at, now)
        assert.deepEqual(saved().reply, committed.reply)
        const selected = branches[0],
            other = branches[1],
            branch = wire(call('PamiMailChoose', { text_id: branchText.id, reply_id: selected.id }), branchLetter.id)
        assert.deepEqual(
            branch.reply.map((row) => row.text_id),
            [branchText.id, selected.textId],
        )
        const settled = f.state()
        assert.throws(
            () => call('PamiMailChoose', { text_id: branchText.id, reply_id: other.id }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => call('PamiMailReward', { u32: other.textId }),
            (e) => e.code === ErrorCode.PamiLetterNotFound,
        )
        assert.deepEqual(f.state(), settled)
        f.store.flushPending()
        const persisted = JSON.parse(disk()).pamiMail.letters[letter.id]
        assert.deepEqual(persisted, saved())
        assert.equal(wire(login()).reply.length, 2)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
