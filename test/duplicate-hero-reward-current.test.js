import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import policy from '../configs/custom-hero-gift-policy.json' with { type: 'json' }

const reward = (itemid) => ({ itemtype: 1, itemid, itemnum: 1 })
function withRule(value, run) {
    const before = policy.otherRewards
    policy.otherRewards = value
    try {
        return run()
    } finally {
        policy.otherRewards = before
    }
}
function gradeItem(tables, heroId) {
    const [itemid, itemnum] = tables.find('hero', heroId).gradeUpItem.split('|')[0].split('#').map(Number)
    return { itemtype: 3, itemid, itemnum }
}
const held = (state, id) =>
    state.player.sbag_infos.items.filter((row) => row.itemid === id).reduce((sum, row) => sum + row.itemnum, 0)

test('an owned hero from an ordinary reward turns into its grade item only when the rule is on', () => {
    const f = petModelFixture('duplicate-hero')
    try {
        const state = structuredClone(f.state()),
            id = 101008,
            item = gradeItem(f.tables, id)
        for (const rule of ['closed', 'grade-item'])
            withRule(rule, () => {
                const s = structuredClone(state)
                s.player.heros_info.heros = s.player.heros_info.heros.filter((hero) => hero.conf_id !== id)
                const first = grantRewards(f.tables, s, [reward(id)])
                assert.equal(first[0].itemtype, 1)
                assert.equal(held(s, item.itemid), 0)
                const again = grantRewards(f.tables, s, [reward(id)])
                assert.equal(s.player.heros_info.heros.filter((hero) => hero.conf_id === id).length, 1)
                assert.equal(s.heroAcquisitionCounts[id], 2)
                assert.equal(held(s, item.itemid), rule === 'closed' ? 0 : item.itemnum)
                assert.deepEqual(
                    again.map(({ itemtype, itemid }) => [itemtype, itemid]),
                    [rule === 'closed' ? [1, id] : [3, item.itemid]],
                )
            })
    } finally {
        f.store.close()
    }
})

test('the sign-in hero of an account that owns it arrives as a grade item', () => {
    const f = petModelFixture('duplicate-hero-sign')
    try {
        const day = f.tables
                .get('game_events_day_attendance')
                .find((row) => row.eventId === 2001 && parseRewards(row.reward)[0].itemtype === 1),
            id = parseRewards(day.reward)[0].itemid,
            item = gradeItem(f.tables, id)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = f.tables.get('task').map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            grantRewards(f.tables, s, [reward(id)])
        })
        // Logging in again opens the sign-in card. Only its day is moved on.
        for (const key of Object.keys(f.session)) delete f.session[key]
        f.call('EnterGame', { open_id: f.name })
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[2001].sign.count = day.date
        })
        const before = held(f.state(), item.itemid),
            entry = f.protocol.byName.get('CSProtoActivityDailySign'),
            packets = withRule('grade-item', () =>
                f.call('ActivityDailySign', { activity_id: 2001, reward_bit: 2 ** (day.date - 1) }),
            ),
            reply = f.protocol.decode(entry.rsp, packets.find((packet) => packet.id === entry.id).payload)
        assert.deepEqual(
            reply.rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            [item],
        )
        assert.equal(held(f.state(), item.itemid), before + item.itemnum)
        assert.equal(f.state().player.heros_info.heros.filter((hero) => hero.conf_id === id).length, 1)
    } finally {
        f.store.close()
    }
})
