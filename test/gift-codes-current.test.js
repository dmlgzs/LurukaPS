import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { GiftCodeStatus } from '../src/gift-codes.js'

test('current configured6131 producer pushes5907 before6134 and5906 claims its exact uint64 mail once with rollback and reconnect', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        now = 1796144608,
        promotion = {
            id: 'current-mail-flow',
            code: 'TEST-CURRENT',
            starts_at: now - 1,
            ends_at: now + 3600,
            minimum_level: 1,
            mail: { sender: '本地测试', title: '当前兑换码测试', content: '仅用于私有测试', duration: 86400 },
            rewards: [{ itemtype: 10, itemid: 2, itemnum: 9 }],
        },
        game = new Game(protocol, store, tables, {
            clock: () => now,
            giftCodeConfig: { schema_version: 1, mode: 'local-configured-mail', codes: [promotion] },
        }),
        session = {},
        encode = protocol.encode
    let seq = 1
    const entry = (name) => protocol.byName.get('CSProto' + name),
        call = (name, request = {}, target = session) => {
            const e = entry(name)
            return game.dispatch(target, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        decode = (packets, name) => {
            const e = entry(name),
                packet = packets.find((p) => p.id === e.id)
            assert(packet, name)
            return protocol.decode(e.rsp, packet.payload)
        },
        persisted = () => ({
            player: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
            requests: store.db.prepare('SELECT * FROM request_log ORDER BY id').all(),
            sequences: store.db.prepare('SELECT * FROM sequences').all(),
        })
    try {
        assert(tables.find('currency', promotion.rewards[0].itemid), 'Use a current currency definition')
        call('EnterGame', { open_id: 'gift-codes-current' })
        const initial = decode(call('GetMailboxSummary'), 'GetMailboxSummary').summary,
            gold = state().player.basic_info.gold,
            existingMails = structuredClone(state().mail),
            before = persisted()
        const deltaEntry = protocol.byName.get('SCProtoMailboxDelta')
        protocol.encode = function (name, value) {
            if (name === deltaEntry.rsp) throw Error('gift-code current mailbox codec rollback')
            return encode.call(this, name, value)
        }
        assert.throws(
            () => call('ExchangeGiftCode', { code: promotion.code }),
            /gift-code current mailbox codec rollback/,
        )
        protocol.encode = encode
        assert.deepEqual(persisted(), before, 'Sequence allocation, mail and redemption receipt must all roll back')
        const packets = call('ExchangeGiftCode', { code: promotion.code }),
            delta = protocol.decode(deltaEntry.rsp, packets.find((p) => p.id === deltaEntry.id).payload).delta,
            status = decode(packets, 'ExchangeGiftCodeNtf'),
            change = delta.changes.find((c) => c.mail)
        assert.equal(status.status_code, GiftCodeStatus.Success)
        assert(!packets.some((p) => p.id === entry('ExchangeGiftCode').id), 'Business result is the dedicated6134 push')
        assert(
            packets.findIndex((p) => p.id === deltaEntry.id) <
                packets.findIndex((p) => p.id === entry('ExchangeGiftCodeNtf').id),
        )
        assert.equal(delta.base_version, initial.mailbox_version)
        assert.equal(BigInt(delta.mailbox_version), BigInt(initial.mailbox_version) + 1n)
        const mail = change.mail,
            guid = mail.mail_id
        assert(BigInt(guid) > BigInt(Number.MAX_SAFE_INTEGER))
        assert.equal(guid, state().giftCodeClaims.by_id[promotion.id].mail_guid)
        assert.equal(change.mail_id, guid)
        assert.equal(Buffer.from(mail.title, 'base64').toString('utf8'), promotion.mail.title)
        assert.equal(Buffer.from(mail.content, 'base64').toString('utf8'), promotion.mail.content)
        assert.equal(mail.expire_time, now + promotion.mail.duration)
        assert.deepEqual(
            mail.reward.rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            promotion.rewards,
        )
        assert.equal(
            state().player.basic_info.gold,
            gold,
            'Redeem creates mail; it does not directly grant the attachment',
        )
        const duplicate = call('ExchangeGiftCode', { code: promotion.code })
        assert.equal(decode(duplicate, 'ExchangeGiftCodeNtf').status_code, GiftCodeStatus.AlreadyUsed)
        assert(!duplicate.some((p) => p.id === deltaEntry.id))
        assert.equal(state().mail.length, existingMails.length + 1)
        assert.deepEqual(
            state().mail.filter((m) => m.guid !== guid),
            existingMails,
        )
        const request = { selector: 1, mails: [{ mail_id: guid }], request_id: Buffer.alloc(16, 7).toString('base64') },
            claimed = call('MailClaim', request),
            result = decode(claimed, 'MailClaim')
        assert.equal(result.results[0].code, 0)
        assert.equal(result.results[0].mail_id, guid)
        assert.equal(Buffer.from(result.results[0].claim_id, 'base64').length, 16)
        assert.equal(state().player.basic_info.gold, gold + promotion.rewards[0].itemnum)
        const player = decode(claimed, 'SyncPlayerData')
        assert.equal(
            player.attr_infos.attrs.find((a) => a.attr_id === 2).attr_val,
            String(gold + promotion.rewards[0].itemnum),
        )
        assert(
            claimed.findIndex((p) => p.id === entry('SyncPlayerData').id) <
                claimed.findIndex((p) => p.id === entry('MailClaim').id),
        )
        const reconnected = {}
        call('EnterGame', { open_id: 'gift-codes-current', reconnect: true }, reconnected)
        assert.deepEqual(decode(call('MailClaim', request, reconnected), 'MailClaim'), result)
        assert.equal(state().player.basic_info.gold, gold + promotion.rewards[0].itemnum)
        const finalSummary = decode(call('GetMailboxSummary', {}, reconnected), 'GetMailboxSummary').summary
        assert.equal(finalSummary.total_visible_count, initial.total_visible_count + 1)
        assert.equal(finalSummary.unclaimed_reward_mail_count, initial.unclaimed_reward_mail_count)
        store.flushPending()
        const saved = JSON.parse(persisted().player.state)
        assert.equal(saved.mail.find((m) => m.guid === guid).fetch, true)
        assert.deepEqual(
            saved.mail.filter((m) => m.guid !== guid),
            existingMails,
        )
        assert.equal(saved.giftCodeClaims.by_id[promotion.id].mail_guid, guid)
        assert.equal(saved.player.basic_info.gold, gold + promotion.rewards[0].itemnum)
    } finally {
        protocol.encode = encode
        store.close()
    }
})
