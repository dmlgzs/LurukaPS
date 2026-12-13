import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { storedPlayer } from './stored-player-fixture.js'
import { achievementCatalogue } from '../src/achievements.js'
import { observeMailbox } from '../src/mailbox.js'
import { birthdayMailValue } from '../src/mail-received-progress.js'

test('current birthday-mail achievement follows a visible template receipt, not reward-category3, reading or claiming', () => {
    const f = achievementFixture('mail-received-achievement-current'),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        id = 4030007,
        template = f.tables.get('mail').find((row) => row.type === 3),
        guid = '9007199254740997',
        encode = f.protocol.encode,
        current = () => f.state().achievements.entries[id]
    let now = 1800000000
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(id).supported)
        assert(template)
        const mail = {
            guid,
            template_id: template.id,
            createtm: now,
            visible_time: now + 1,
            effecttm: 60,
            category: 2,
            title: Buffer.from('birthday').toString('base64'),
            content: '',
            sender_id: '',
            reward: { rewards: [] },
        }
        edit((s) => {
            s.mail.push({ ...mail, guid: '9007199254740995', template_id: 1, visible_time: now, category: 3 })
            s.mail.push(structuredClone(mail))
            s.achievements.entries[id] = { value: 1, finishTime: 0, claimed: false }
        })
        const beforeBirthday = f.call('GetMailboxSummary')
        assert(beforeBirthday.some((p) => p.id === 5900))
        assert.equal(current().value, 0, 'a reward-category3 message is not EMailTypes.Birthday3')
        assert.equal(current().finishTime, 0)
        assert.equal(f.state().mailboxV1.receivedBirthday, undefined)
        now++
        const before = f.state(),
            disk = sql(),
            sync = f.protocol.byName.get('CSProtoAchievementSync')
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === sync.rsp && value.achievements.some((row) => row.achievement_id === id)) {
                intercepted = true
                throw Error('birthday-mail-achievement-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('GetMailboxSummary'), /birthday-mail-achievement-codec/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), disk)
        f.protocol.encode = encode
        const packets = f.call('GetMailboxSummary'),
            receipt = f.state().mailboxV1.receivedBirthday,
            achievement = f.protocol.decode(sync.rsp, packets.find((p) => p.id === sync.id).payload)
        assert.deepEqual(receipt, { version: 1, mail_id: guid, template_id: template.id, received_at: now })
        assert(achievement.achievements.some((row) => row.achievement_id === id && row.count[0] === 1))
        assert.equal(current().finishTime, now)
        assert(!f.state().mail.find((row) => row.guid === guid).read)
        assert(!f.state().mail.find((row) => row.guid === guid).fetch)
        f.call('GetMailboxSummary')
        assert.deepEqual(f.state().mailboxV1.receivedBirthday, receipt)
        f.call('AchievementReward', { u32: id })
        assert(current().claimed)
        const rewardId = f.protocol.byName.get('CSProtoAchievementReward').id
        assert.deepEqual(f.reply(f.call('AchievementReward', { u32: id }), rewardId).rewards, [])
        f.call('MailRead', { mail_id: guid })
        f.call('MailDelete', { selector: 1, mail_ids: [guid], request_id: Buffer.alloc(16, 8).toString('base64') })
        assert(f.state().mail.find((row) => row.guid === guid).is_delete)
        assert(!f.state().mailboxV1.views[guid])
        f.call('GetMailboxSummary')
        assert.deepEqual(f.state().mailboxV1.receivedBirthday, receipt)
        assert(current().claimed)
        f.game.dispatch(
            {},
            {
                id: 5001,
                seq: 1,
                payload: f.protocol.encode(f.protocol.byId.get(5001).req, {
                    open_id: 'mail-received-achievement-current',
                    reconnect: true,
                }),
            },
        )
        assert(current().claimed)
        assert.deepEqual(f.state().mailboxV1.receivedBirthday, receipt)
        assert.deepEqual(storedPlayer(f.store, f.session.id).mailboxV1.receivedBirthday, receipt)
        const unknown = f.state(),
            futureReceipt = { version: 9, retained: 'unknown statistics are not a failed mail delivery' },
            another = '9007199254740999'
        unknown.mailboxV1.receivedBirthday = futureReceipt
        unknown.mail.push({ ...mail, guid: another, visible_time: now })
        observeMailbox(f.tables, unknown, now)
        assert(unknown.mailboxV1.views[another])
        assert.deepEqual(unknown.mailboxV1.receivedBirthday, futureReceipt)
        assert.equal(birthdayMailValue(f.tables, unknown, [16040, 3, 0, 0, 1]), null)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
