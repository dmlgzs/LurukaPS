import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'
import { finishTask } from './helpers/valid-player-data.js'

// Current client Populate0601c434 inserts a new text before equal timestamps;
// Populate0601c454 computes availability, while AddNewText0601c466 appends a
// pending text when due. This consumer is independent of server append order.
function nativeTexts(tables, content, now, previous = []) {
    const texts = structuredClone(previous),
        pending = [],
        before = texts.length,
        letter = tables.find('pami_letter_list', content.mail_id)
    for (const record of content.reply) {
        const definition = tables.find('pami_letter_text', record.text_id),
            time = Math.max(content.timestamp + letter.time, record.timestamp) + definition.time,
            text = { id: record.text_id, time }
        if (time > now) pending.push(text)
        else {
            const existing = texts.findIndex((row) => row.id === text.id)
            if (existing >= 0) texts[existing] = text
            else {
                let position = 0
                while (position < texts.length && texts[position].time < time) position++
                texts.splice(position, 0, text)
            }
        }
    }
    return { texts, pending, newIds: texts.slice(before).map((row) => row.id) }
}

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
        disk = () => savedRow(f.store, f.session.id).state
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
            finishTask(state, taskId)
            for (const row of [letter, branchLetter]) {
                const receivedAt = row.id === branchLetter.id ? now + 30 : now - 60
                state.pamiMail.letters[row.id] = {
                    mail_id: row.id,
                    hero_id: '0',
                    timestamp: receivedAt,
                    latest_read: false,
                    reply: [{ text_id: row.firstId, record: 0, timestamp: receivedAt }],
                    reward: [],
                    args: [],
                }
            }
            state.pamiMail.revision++
        })
        const initialPackets = login()
        const activityTab = protocol
            .decode(sync.rsp, initialPackets.find((p) => p.id === sync.id).payload)
            .mail_tab.find((t) => t.mail_type === 3)
        assert.deepEqual(
            activityTab.contents.map((l) => [l.mail_id, l.hero_id]),
            [
                [30201, '101010'],
                [30301, '199008'],
            ],
        )
        const initial = saved()
        assert.equal(initial.hero_id, '0')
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
        assert.equal(delivered.hero_id, '101010')
        assert.equal(wire(packets, branchLetter.id), undefined)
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
        const branchInitial = wire(login(), branchLetter.id),
            warmBefore = nativeTexts(tables, branchInitial, now)
        assert.equal(
            branchInitial.reply[0].timestamp,
            now,
            'Reply to the just-arrived zero-delay text in the same second',
        )
        const selected = branches[0],
            other = branches[1],
            branch = wire(call('PamiMailChoose', { text_id: branchText.id, reply_id: selected.id }), branchLetter.id)
        assert.deepEqual(
            branch.reply.map((row) => row.text_id),
            [branchText.id, selected.textId],
        )
        const warm = nativeTexts(tables, branch, now, warmBefore.texts),
            targetOrder = [branchText.id, selected.textId]
        assert.deepEqual(
            warm.texts.concat(warm.pending).map((row) => row.id),
            targetOrder,
            'Native merge must not place the continuation before its source',
        )
        assert.equal(branch.reply[0].reply_timestamp, now, 'Actual reply time remains unchanged by display ordering')
        assert.equal(
            branch.reply[1].timestamp,
            now + 1,
            'Only an equal-second zero-delay continuation uses the next representable second',
        )
        assert.deepEqual(warm.newIds, [], 'Pending text must not misidentify the old source as a new text')
        const sameSecond = saved(branchLetter.id)
        call('PamiMailChoose', { text_id: branchText.id, reply_id: selected.id })
        assert.deepEqual(saved(branchLetter.id), sameSecond, 'A same-second retry does not move the pending delivery')
        call('PamiMailRead', { u32: branchLetter.id })
        assert.throws(
            () => call('PamiMailReward', { u32: selected.textId }),
            (e) => e.code === ErrorCode.PamiLetterNotFound,
        )
        now++
        // AddNewText appends a due text and marks the letter unread. A cold
        // Populate at the same instant must reconstruct the identical order.
        for (const text of warm.pending)
            if (text.time <= now && !warm.texts.some((row) => row.id === text.id)) warm.texts.push(text)
        assert.deepEqual(
            warm.texts.map((row) => row.id),
            targetOrder,
        )
        const cold = nativeTexts(tables, wire(login(), branchLetter.id), now)
        assert.deepEqual(
            cold.texts.map((row) => row.id),
            targetOrder,
        )
        call('PamiMailRead', { u32: branchLetter.id })
        assert.equal(
            saved(branchLetter.id).read_at,
            now,
            'Reading after pending delivery acknowledges the new text even if the source was read earlier',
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
