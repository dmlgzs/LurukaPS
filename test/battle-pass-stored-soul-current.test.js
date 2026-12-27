import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { parseRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

const now = 1800000000
function currentChoice(f) {
    const { season } = prepareBattlePass(f.tables, f.state(), now),
        rows = season.rewards.filter((r) => r.soulessenceMark === 1)
    assert.equal(rows.length, 1)
    const row = rows[0],
        rewards = parseRewards(row.advancedReward)
    assert.equal(rewards.length, 1)
    assert.equal(rewards[0].itemtype, 3)
    assert.equal(rewards[0].itemnum, 1)
    const box = f.tables.find('common_item', rewards[0].itemid),
        choices = parseRewards(box.giftBagReward)
    assert.equal(box.useType, 28)
    assert(choices.length > 0 && choices.every((r) => r.itemtype === 9 && r.itemnum === 1))
    return { season, row, box, choice: choices[0] }
}
function paidCheckpoint(f, selection) {
    f.store.transact(f.session.id, 0, (s) => {
        // Trusted paid/earned-level checkpoint. Lower receipts are already
        // consumed so the test never replays thirty levels of unrelated loot.
        const { ledger } = prepareBattlePass(f.tables, s, now)
        ledger.pay_state = 1
        ledger.level = selection.row.level
        ledger.free = selection.season.rewards.filter((r) => r.level <= ledger.level).map((r) => r.level)
        ledger.paid = selection.season.rewards.filter((r) => r.level < ledger.level).map((r) => r.level)
    })
}
const stock = (s, id) => s.player.sbag_infos.items.filter((r) => r.itemid === id).reduce((n, r) => n + r.itemnum, 0)

test('current paid marked tier grants the stored soul gift through18001, then6030 selects a real soul exactly once', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'battle-pass-stored-soul-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'battle-pass-stored-soul-current'
    let f = achievementFixture(name, file)
    const state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        reply = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id)),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const selection = currentChoice(f),
            { row, box, choice } = selection,
            request = { level: row.level, is_paid: true }
        assert.equal(state().starterProfile.mode, 'normal')
        assert.equal(stock(state(), box.id), 0)
        f.store.transact(f.session.id, 0, (s) => {
            prepareBattlePass(f.tables, s, now).ledger.level = row.level
        })
        assert.throws(() => f.call('BattlePassGetLevelReward', request), { code: ErrorCode.BattlePassNotPaid })
        paidCheckpoint(f, selection)
        const before = state(),
            saved = disk(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (
                type === f.protocol.byId.get(18001).rsp &&
                value.rewards?.some((r) => r.itemtype === 3 && r.itemid === box.id)
            )
                throw new Error('stored soul tier codec failure')
            return encode.call(this, type, value)
        }
        assert.throws(() => f.call('BattlePassGetLevelReward', request), /stored soul tier codec failure/)
        f.protocol.encode = encode
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), saved)
        const packets = f.call('BattlePassGetLevelReward', request),
            result = reply(packets, 'BattlePassGetLevelReward')
        assert.deepEqual(
            result.rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
            [[3, box.id, 1]],
        )
        assert.equal(stock(state(), box.id), 1)
        assert.equal(
            state().player.soulessence_infos.soulessences.length,
            before.player.soulessence_infos.soulessences.length,
        )
        assert(
            packets.findIndex((p) => p.id === 5008) >= 0 &&
                packets.findIndex((p) => p.id === 5008) < packets.findIndex((p) => p.id === 18001),
        )
        const syncId = f.protocol.byName.get('SCProtoBattlePassLevelRewardSync').id
        assert(
            packets.findIndex((p) => p.id === syncId) >= 0 &&
                packets.findIndex((p) => p.id === syncId) < packets.findIndex((p) => p.id === 18001),
        )
        assert.deepEqual(reply(f.call('BattlePassGetLevelReward', request), 'BattlePassGetLevelReward').rewards, [])
        const selected = f.call('UseItem', {
                itemid: box.id,
                num: 1,
                args: [String(choice.itemtype), String(choice.itemid)],
            }),
            award = reply(selected, 'UseItem').rewards.find((r) => r.itemtype === 9 && r.itemid === choice.itemid)
        assert(award?.guid)
        assert.equal(stock(state(), box.id), 0)
        assert(
            state().player.soulessence_infos.soulessences.some(
                (r) => String(r.guid) === award.guid && r.id === choice.itemid,
            ),
        )
        assert(
            selected.findIndex((p) => p.id === 5008) >= 0 &&
                selected.findIndex((p) => p.id === 5008) < selected.findIndex((p) => p.id === 6030),
        )
        const souls = structuredClone(state().player.soulessence_infos.soulessences)
        f.store.close()
        f = achievementFixture(name, file)
        assert.equal(stock(state(), box.id), 0)
        assert.deepEqual(state().player.soulessence_infos.soulessences, souls)
        assert.deepEqual(reply(f.call('BattlePassGetAllLevelReward'), 'BattlePassGetAllLevelReward').rewards, [])
        assert.equal(stock(state(), box.id), 0)
    } finally {
        f.store.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('current18004 batch includes the unclaimed stored soul tier instead of skipping its mark', () => {
    const f = achievementFixture('battle-pass-stored-soul-batch')
    try {
        const selection = currentChoice(f),
            { row, box } = selection
        paidCheckpoint(f, selection)
        const packets = f.call('BattlePassGetAllLevelReward'),
            ack = packets.find((p) => p.id === 18004),
            result = f.protocol.decode(f.protocol.byId.get(18004).rsp, ack.payload)
        assert.equal(result.src, 133)
        assert.deepEqual(
            result.rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
            [[3, box.id, 1]],
        )
        assert.equal(stock(f.state(), box.id), 1)
        assert(prepareBattlePass(f.tables, f.state(), now).ledger.paid.includes(row.level))
        assert.equal(prepareBattlePass(f.tables, f.state(), now).ledger.soulChoice, undefined)
        const repeated = f.call('BattlePassGetAllLevelReward').find((p) => p.id === 18004)
        assert.deepEqual(f.protocol.decode(f.protocol.byId.get(18004).rsp, repeated.payload).rewards, [])
        assert.equal(stock(f.state(), box.id), 1)
    } finally {
        f.store.close()
    }
})
