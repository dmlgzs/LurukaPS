import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { birthdayTemplate, deliverBirthdayMail } from '../src/mail-received-progress.js'

// The two current birthday letters (2627/2728) share type3, iscollection1 and
// jumpType0; the client has no discriminator, so the highest ID is the current
// LOCAL template. Delivery is per owner/year and rewardless (mail has no
// attachment column).
const NOW = 1800000000
const dateOf = (at) => {
    const date = new Date(at * 1000)
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() }
}
const atDate = (year, month, day) => Math.floor(new Date(year, month - 1, day, 12, 0, 0).getTime() / 1000)
const fakeTables = (mail) => ({ get: (name) => (name === 'mail' ? mail : []) })
const baseState = (birthday, owner = 42) => ({
    player: { basic_info: { id: owner, birthday } },
    mail: [],
})

test('birthday delivery uses the current template once per owner and year with a deterministic identity', () => {
    const tables = fakeTables([
        { id: 2627, type: 3 },
        { id: 2728, type: 3 },
        { id: 6004, type: 4 },
    ])
    assert.equal(birthdayTemplate(tables).id, 2728, 'highest type3 ID is current')
    const today = dateOf(NOW),
        state = baseState({ month: today.month, day: today.day })
    assert.equal(deliverBirthdayMail(tables, state, NOW), true)
    assert.equal(state.mail.length, 1)
    const [mail] = state.mail
    assert.equal(mail.template_id, 2728)
    assert.equal(mail.createtm, NOW)
    assert.deepEqual(mail.reward, { rewards: [] })
    assert.equal(mail.fetch, false)
    assert.equal(mail.read, false)
    assert.equal(mail.is_delete, false)
    assert.match(mail.guid, /^[1-9]\d*$/)
    // Same year: no second letter even after a reconnect/day change.
    assert.equal(deliverBirthdayMail(tables, state, NOW + 3600), false)
    assert.equal(state.mail.length, 1)
    // Next year on the same date: a new identity and a new letter.
    const next = atDate(today.year + 1, today.month, today.day)
    assert.equal(deliverBirthdayMail(tables, state, next), true)
    assert.equal(state.mail.length, 2)
    assert.notEqual(state.mail[1].guid, mail.guid)
})

test('birthday delivery ignores another date, an empty or malformed birthday, and a missing type3 template', () => {
    const tables = fakeTables([{ id: 2728, type: 3 }])
    const today = dateOf(NOW),
        other = { month: (today.month % 12) + 1, day: today.day }
    assert.equal(deliverBirthdayMail(tables, baseState(other), NOW), false)
    assert.equal(deliverBirthdayMail(tables, baseState({}), NOW), false)
    assert.equal(deliverBirthdayMail(tables, baseState({ month: 13, day: 1 }), NOW), false)
    assert.equal(deliverBirthdayMail(tables, baseState({ month: 2, day: 30 }), NOW), false)
    assert.equal(deliverBirthdayMail(fakeTables([{ id: 6004, type: 4 }]), baseState({ month: today.month, day: today.day }), NOW), false)
    const noOwner = baseState({ month: today.month, day: today.day }, 0)
    assert.equal(deliverBirthdayMail(tables, noOwner, NOW), false)
})

test('February29 is delivered on February28 in a common year but not in a leap year', () => {
    const tables = fakeTables([{ id: 2728, type: 3 }])
    const common = baseState({ month: 2, day: 29 })
    assert.equal(deliverBirthdayMail(tables, common, atDate(2027, 2, 28)), true)
    assert.equal(deliverBirthdayMail(tables, common, atDate(2028, 2, 28)), false, 'leap year keeps Feb28 free')
    assert.equal(deliverBirthdayMail(tables, common, atDate(2028, 2, 29)), true)
    const other = baseState({ month: 2, day: 28 })
    assert.equal(deliverBirthdayMail(tables, other, atDate(2027, 2, 28)), true)
})

test('mailbox observation delivers the birthday letter and records the achievement receipt', () => {
    const f = achievementFixture('mail-birthday-delivery-current'),
        today = dateOf(NOW)
    f.game.clock = () => NOW
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.birthday = { month: today.month, day: today.day }
        })
        const template = birthdayTemplate(f.tables)
        const packets = f.call('GetMailboxSummary')
        assert(packets.some((p) => p.id === 5900))
        const delivered = f.state().mail.filter((mail) => mail.template_id === template.id)
        assert.equal(delivered.length, 1)
        assert.equal(f.state().mailboxV1.receivedBirthday.template_id, template.id)
        // A second sync neither duplicates the letter nor the receipt.
        f.call('GetMailboxSummary')
        assert.equal(f.state().mail.filter((mail) => mail.template_id === template.id).length, 1)
    } finally {
        f.store.close()
    }
})
