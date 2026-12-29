import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { storedPlayer } from './stored-player-fixture.js'
import { createEggs } from '../src/eggs.js'
import { MailOperationCode, registerMailbox, observeMailbox } from '../src/mailbox.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'

test('5908 validates each bag cursor once per claim batch and rechecks it on the next request', () => {
    const tables = new Tables(configuration().tables),
        now = 1796144608
    let reads = 0
    const bag = () => [
        {
            get guid() {
                reads++
                return 40
            },
        },
    ]
    const mail = (guid) => ({
        guid,
        createtm: now,
        reward: {
            rewards: [
                { itemtype: 9, itemid: 10196, itemnum: 1 },
                { itemtype: 33, itemid: 91110111, itemnum: 1 },
                { itemtype: 14, itemid: 50001001, itemnum: 1 },
            ],
        },
    })
    const souls = bag()
    const state = {
        player: { soulessence_infos: { soulessences: souls } },
        ornaments: bag(),
        petEggs: bag(),
        mail: [mail('1'), mail('2')],
    }
    const handlers = {}
    registerMailbox((name, handler) => (handlers[name] = handler))
    const c = { tables, state, now, combatSessionId: 'test', push() {}, pushBefore() {}, randomInt: () => 0 }
    handlers.StartMailClaimAll(c, { request_seq: '1' })
    assert.equal(reads, 3)
    for (const items of [souls, state.ornaments, state.petEggs]) {
        assert.deepEqual(
            items.slice(1).map((r) => r.guid),
            [41, 42],
        )
        items.push({ guid: 81 })
    }
    state.mail.push(mail('3'), mail('4'))
    handlers.StartMailClaimAll(c, { request_seq: '2' })
    assert.equal(reads, 6)
    for (const items of [souls, state.ornaments, state.petEggs])
        assert.deepEqual(
            items.slice(-2).map((r) => r.guid),
            [82, 83],
        )
})

test('5908 preflights multiple egg rows before rolling equipment or copying unrelated player history', () => {
    const tables = new Tables(configuration().tables),
        now = 1796144608
    const limit = Number(tables.get('game').find((r) => r.title === 'PET_EGG_LIMITS').value)
    const egg = { itemtype: 14, itemid: 50001001, itemnum: 1 }
    const item = { itemtype: 33, itemid: 91110111, itemnum: 1 }
    const mail = (guid, rewards) => ({ guid, createtm: now, reward: { rewards }, fetch: false })
    const state = {
        petEggs: Array.from({ length: limit - 1 }, (_, i) => ({ guid: i + 1, configid: egg.itemid })),
        mail: [mail('1', [item, egg, egg]), mail('2', [item, egg])],
    }
    let copies = 0
    Object.defineProperty(state, 'unrelatedHistory', {
        enumerable: true,
        get() {
            copies++
            return []
        },
    })
    const handlers = {}
    registerMailbox((name, handler) => (handlers[name] = handler))
    observeMailbox(tables, state, now)
    const c = { tables, state, now, combatSessionId: 'test', push() {}, pushBefore() {}, randomInt: () => 0 }
    handlers.StartMailClaimAll(c, { request_seq: '1' })
    assert.equal(copies, 0)
    assert.deepEqual(
        state.mail.map((m) => m.fetch),
        [false, true],
    )
    assert.equal(state.ornaments.length, 1)
    assert.equal(state.petEggs.length, limit)
    assert.equal(state.petEggs.at(-1).guid, limit)
    assert.equal(state.mailboxV1.all['s:test:1'].update.summary_code, MailOperationCode.ClaimPartialCapacityFull)
})

test('full egg inventory defers only the affected mail and a fresh 5906 receives its complete reward once', () => {
    const f = petModelFixture('mail-egg-limit')
    const read = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const limit = Number(f.tables.get('game').find((r) => r.title === 'PET_EGG_LIMITS').value)
    const blocked = '9007199254740994'
    const gold = (itemnum) => ({ itemtype: 10, itemid: 2, itemnum })
    const mail = (guid, rewards) => ({
        guid,
        createtm: f.game.clock() - 1,
        effecttm: 86400,
        title: '',
        content: '',
        sender_id: '',
        read: false,
        fetch: false,
        collect: false,
        reward: { rewards },
    })
    try {
        f.store.transact(f.session.id, 0, (s) => {
            for (const row of s.mail) row.read = row.fetch = true
            createEggs(f.tables, s, 50001001, limit - (s.petEggs?.length ?? 0), () => 0)
            s.mail.push(
                mail(blocked, [gold(11), { itemtype: 14, itemid: 50001001, itemnum: 1 }]),
                mail('9007199254740995', [gold(7)]),
            )
        })
        // Establish the client's real inventory baseline after seeding the
        // full bag. No old rows should need to be sent with the new egg.
        const session = {}
        const call = (name, data) => f.call(name, data, session)
        const login = call('EnterGame', { open_id: f.name })
        assert.equal(read(login, 6518).egg_infos.eggs.length, limit)
        call('GetMailboxSummary')
        const before = f.state()
        const claimAll = call('StartMailClaimAll', { request_seq: '1' })
        const end = read(claimAll, 5909)
        assert.equal(end.summary_code, MailOperationCode.ClaimPartialCapacityFull)
        assert.equal(end.results.find((r) => r.mail_id === blocked).code, MailOperationCode.ClaimCapacityFull)
        assert.equal(f.state().mail.find((r) => r.guid === blocked).fetch, false)
        assert.equal(f.state().player.basic_info.gold, before.player.basic_info.gold + 7)
        assert.equal(f.state().nextEggGuid, before.nextEggGuid)
        assert(!claimAll.some((p) => p.id === 6518))
        const single = (n) =>
            call('MailClaim', {
                selector: 1,
                mails: [{ mail_id: blocked }],
                request_id: Buffer.alloc(16, n).toString('base64'),
            })
        assert.equal(read(single(1), 5906).code, MailOperationCode.ClaimCapacityFull)
        f.store.transact(f.session.id, 0, (s) => {
            s.petEggs.pop()
        })
        const retried = single(2)
        const response = read(retried, 5906)
        assert.equal(response.code, MailOperationCode.Ok)
        const { eggs } = read(retried, 6518).egg_infos
        assert.equal(eggs.length, 1)
        const egg = eggs[0]
        assert.equal(egg.configid, 50001001)
        assert.equal(String(egg.guid), response.results[0].rewards.rewards.find((r) => r.itemtype === 14).guid)
        assert(retried.findIndex((p) => p.id === 6518) < retried.findIndex((p) => p.id === 5906))
        assert.deepEqual(read(single(2), 5906), response)
        assert.equal(f.state().petEggs.length, limit)
        assert.equal(f.state().nextEggGuid, before.nextEggGuid + 1)
        assert.equal(f.state().player.basic_info.gold, before.player.basic_info.gold + 18)
    } finally {
        f.store.close()
    }
})

test('mail attachment drafts publish changed books and saddles once and discard failed notifications', () => {
    const f = petModelFixture('mail-profile-ledgers'),
        packet = f.game.packet
    try {
        f.store.transact(f.session.id, 0, (s) => {
            for (const item of s.mail) item.fetch = item.read = true
            s.mail.push({
                guid: '9007199254740993',
                createtm: f.game.clock() - 10,
                effecttm: 86400,
                title: '',
                content: '',
                sender_id: '',
                read: false,
                fetch: false,
                collect: false,
                reward: {
                    rewards: [
                        { itemtype: 28, itemid: 10015, itemnum: 1 },
                        { itemtype: 25, itemid: 500024, itemnum: 1 },
                    ],
                },
            })
        })
        f.call('GetMailboxSummary')
        const claim = () => f.call('StartMailClaimAll', { request_seq: '1' }),
            before = f.state()
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoReadHandbookInfoSync') throw Error('mail book codec')
            return packet.call(this, name, ...args)
        }
        assert.throws(claim, /mail book codec/)
        assert.deepEqual(f.state(), before)
        f.game.packet = packet
        const first = claim(),
            retry = claim()
        for (const id of [11025, 6565]) {
            assert.equal(first.filter((p) => p.id === id).length, 1)
            assert(!retry.some((p) => p.id === id))
        }
        assert.equal(f.state().readingBooks[10015].book_state, 0)
        assert.deepEqual(f.state().mountSaddles, [500024])
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})

test('current Game5908 precedes5909 and claims two mails once with atomic rollback and fresh-connection sequence reuse', () => {
    const f = petModelFixture('mail-claim-all-current'),
        { protocol } = f,
        encode = protocol.encode,
        now = f.game.clock()
    const entry = (name) => protocol.byName.get(name),
        start = entry('CSProtoStartMailClaimAll'),
        update = entry('SCProtoMailClaimAllUpdate'),
        player = entry('CSProtoSyncPlayerData'),
        decode = (packets, e) => {
            const packet = packets.find((p) => p.id === e.id)
            assert(packet, e.name)
            return protocol.decode(e.rsp, packet.payload)
        },
        mail = (guid, amount) => ({
            guid,
            createtm: now - 10,
            effecttm: 86400,
            title: Buffer.from('批量领取测试').toString('base64'),
            sender_id: Buffer.from('本地测试').toString('base64'),
            content: Buffer.from('当前协议的私有收件箱检查点').toString('base64'),
            read: false,
            fetch: false,
            collect: false,
            reward: { rewards: [{ itemtype: 10, itemid: 2, itemnum: amount }] },
        }),
        persisted = () => ({
            player: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            ...(f.store.layoutVersion === 5
                ? {
                      mailRows: f.store.db
                          .prepare(
                              "SELECT * FROM player_extensions WHERE account_id=? AND (namespace='ext.mail' OR namespace LIKE 'ext.mailboxV1.%') ORDER BY namespace,ordinal",
                          )
                          .all(f.session.id),
                  }
                : {}),
            logs: f.store.db.prepare('SELECT * FROM request_log ORDER BY id').all(),
        })
    try {
        assert(f.tables.find('currency', 2))
        const ids = ['9007199254740993', '9007199254740994'],
            amounts = [7, 9]
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted inbox checkpoint: existing mail has already been claimed.
            // Do not run starter reward acquisition or remove its saved content.
            for (const item of state.mail) item.fetch = item.read = true
            state.mail.push(...ids.map((id, i) => mail(id, amounts[i])))
        })
        const initial = decode(f.call('GetMailboxSummary'), entry('CSProtoGetMailboxSummary')).summary,
            before = persisted(),
            gold = f.state().player.basic_info.gold
        assert.equal(initial.unclaimed_reward_mail_count, 2)
        protocol.encode = function (name, value) {
            if (name === update.rsp) throw Error('claim-all terminal update rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('StartMailClaimAll', { request_seq: '1' }), /claim-all terminal update rollback/)
        protocol.encode = encode
        assert.deepEqual(persisted(), before, 'Rewards, flags, operations and mailbox versions roll back together')
        const packets = f.call('StartMailClaimAll', { request_seq: '1' }),
            ack = decode(packets, start),
            terminal = decode(packets, update)
        assert.equal(ack.request_seq, '1')
        assert.equal(ack.code, 0)
        assert.equal(ack.state, 1)
        assert.equal(terminal.operation_id, ack.operation_id)
        assert.equal(terminal.update_seq, '1')
        assert.equal(terminal.state, 2)
        assert.equal(terminal.summary_code, 0)
        assert.equal(terminal.has_pending, false)
        assert.deepEqual(terminal.results.map((r) => r.mail_id).sort(), ids)
        for (const result of terminal.results) {
            assert.equal(result.code, 0)
            assert.equal(result.status, 3)
            assert.equal(Buffer.from(result.claim_id, 'base64').length, 16)
            const [{ itemtype, itemid, itemnum }] = result.rewards.rewards
            assert.deepEqual(
                { itemtype, itemid, itemnum },
                { itemtype: 10, itemid: 2, itemnum: amounts[ids.indexOf(result.mail_id)] },
            )
        }
        assert(packets.findIndex((p) => p.id === player.id) < packets.findIndex((p) => p.id === start.id))
        assert(
            packets.findIndex((p) => p.id === start.id) < packets.findIndex((p) => p.id === update.id),
            'Use actual Game ordering, not a synthetic fixture order',
        )
        assert.equal(f.state().player.basic_info.gold, gold + 16)
        assert.equal(decode(packets, player).attr_infos.attrs.find((a) => a.attr_id === 2).attr_val, String(gold + 16))
        const replay = f.call('StartMailClaimAll', { request_seq: '1' })
        assert.deepEqual(decode(replay, start), ack)
        assert.deepEqual(decode(replay, update), terminal)
        assert.equal(f.state().player.basic_info.gold, gold + 16)
        const third = '9007199254740995'
        f.store.transact(f.session.id, 0, (state) => state.mail.push(mail(third, 5)))
        const reconnected = {},
            oldToken = f.session.token
        f.call('EnterGame', { open_id: f.name, reconnect: true }, reconnected)
        assert.notEqual(reconnected.token, oldToken)
        const next = f.call('StartMailClaimAll', { request_seq: '1' }, reconnected),
            nextAck = decode(next, start),
            nextUpdate = decode(next, update)
        assert.notEqual(nextAck.operation_id, ack.operation_id)
        assert.equal(nextUpdate.operation_id, nextAck.operation_id)
        assert.deepEqual(
            nextUpdate.results.map((r) => r.mail_id),
            [third],
        )
        assert.equal(nextUpdate.results[0].rewards.rewards[0].itemnum, 5)
        assert.equal(f.state().player.basic_info.gold, gold + 21)
        f.store.flushPending()
        const saved = storedPlayer(f.store, f.session.id)
        assert([...ids, third].every((id) => saved.mail.find((m) => m.guid === id).fetch === true))
        assert.equal(saved.player.basic_info.gold, gold + 21)
        assert.equal(Object.keys(saved.mailboxV1.all).length, 2)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
