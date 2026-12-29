import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { firstEntrustChestFree } from '../src/entrust.js'
import { ErrorCode } from '../src/error-codes.js'

test('table firstclear grants one zero-stamina first commission reward and9001 survives login before paid repeats', () => {
    const f = materialServerFixture('entrust-first-free-current'),
        sql = () => f.store.db.prepare('SELECT account_id,revision,state FROM players').get(),
        edit = (fn) => f.store.transact(sql().account_id, 0, fn),
        snapshot = () => ({
            state: structuredClone(f.state()),
            pending: structuredClone([...f.store.pending]),
            sql: sql(),
        }),
        balance = () => Number(f.state().player.attr_infos.attrs.find((r) => r.attr_id === 3).attr_val),
        instance = (packets) =>
            f.protocol
                .decode(f.protocol.byId.get(9001).rsp, packets.find((p) => p.id === 9001).payload)
                .infos.find((r) => r.ins_id === f.catalog.get(4).dungeon.id),
        win = () => {
            const stars = [],
                unlocks = []
            f.call('MultiCampaignPlayerLoadFinish')
            for (let n = 0; !f.run().battle_complete && n < 12; n++) {
                const stage = f.catalog.stages(4).find((r) => r.index === f.run().stage_index)
                assert(stage)
                if (stage.type === 13) f.interact(stage.row.id)
                else {
                    assert.equal(stage.type, 50)
                    for (const p of f.hurt(stage.row.id)) {
                        if (p.id === 9518)
                            stars.push(...f.protocol.decode(f.protocol.byId.get(9518).rsp, p.payload).data)
                        if (p.id === 9004)
                            unlocks.push(...f.protocol.decode(f.protocol.byId.get(9004).rsp, p.payload).u32s)
                    }
                }
            }
            assert.equal(f.run().battle_complete, true)
            assert.deepEqual(unlocks, stars.length ? [f.catalog.get(4).dungeon.id] : [])
            return stars
        }
    try {
        edit((s) => {
            s.tasks = []
            s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
            s.entrust.records[3] = {
                entrust_id: 3,
                entrust_star: 3,
                success_time: '1790000000',
                group_id: 1,
                difficulty_id: 0,
                entrust_start_bit: 7,
                first_reward_claimed: true,
            }
        })
        const initial = instance(f.login())
        assert.equal(initial, undefined, 'An unplayed commission has no instance in 9001')
        assert.equal(firstEntrustChestFree(f.state(), { entrust_id: 4 }, f.catalog.chest(4)), true)
        f.call('EnterEntrust', { entrust_id: 4 })
        const diamond = f.state().player.basic_info.diamond
        assert.deepEqual(
            win().map(({ star, rewards }) => [
                star,
                rewards.src,
                rewards.rewards[0].itemid,
                rewards.rewards[0].itemnum,
            ]),
            [
                [1, 107, 1531007, 1],
                [2, 107, 1531008, 1],
                [3, 107, 1, 50],
            ],
        )
        assert.equal(f.state().player.basic_info.diamond, diamond + 50)
        assert.equal(instance(f.login()).first_reward, false)
        const box = f.catalog.chest(4)
        assert.equal(box.firstclear, 2)
        edit((s) => {
            s.player.attr_infos.attrs.find((r) => r.attr_id === 3).attr_val = '0'
        })
        const before = snapshot(),
            encode = f.protocol.encode
        assert.throws(() => f.call('StaminaBoxGet', { box_id: box.id, times: 2 }), {
            code: ErrorCode.StaminaBoxTimesInvalid,
        })
        assert.deepEqual(snapshot(), before)
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9001).rsp) throw Error('first-free-receipt-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('StaminaBoxGet', { box_id: box.id, times: 1 }), /first-free-receipt-codec/)
            assert.deepEqual(snapshot(), before, 'cost, reward and first-reward state are one transaction')
        } finally {
            f.protocol.encode = encode
        }
        const free = f.call('StaminaBoxGet', { box_id: box.id, times: 1 }),
            rewards = f.reply('StaminaBoxGet', free).reward.rewards
        assert.equal(balance(), 0, 'first configured free claim works with no stamina')
        assert.equal(
            rewards.find((r) => r.itemtype === 10 && r.itemid === 10).itemnum,
            300,
            'fixed table XP is not removed by the fee waiver',
        )
        assert(rewards.length > 1)
        assert.equal(rewards.find((r) => r.itemtype === 10 && r.itemid === 11).itemnum, 150)
        assert.equal(instance(free).first_reward, true)
        assert.equal(instance(free).auto_afk_unlocked, true)
        assert.equal(f.state().entrust.records[4].first_reward_claimed, true)
        const paidOnce = structuredClone(f.state().player)
        assert.deepEqual(
            f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: box.id, times: 1 })).reward.rewards,
            [],
        )
        assert.deepEqual(f.state().player, paidOnce)
        assert.equal(instance(f.login()).first_reward, true)
        f.call('ReEnterEntrust', { entrust_id: 4 })
        const fresh = f.state().entrust.run.instance_id
        const attempt = f.call('ReEnterEntrust', { entrust_id: 4 })
        assert.equal(f.run().instance_id, fresh)
        assert(attempt.some((p) => p.id === 9508))
        assert(!attempt.some((p) => p.id === 9103 || p.id === 9518 || p.id === 10800))
        assert.deepEqual(win(), [], 'a paid repeat cannot recreate first-star grants')
        assert.equal(f.state().player.basic_info.diamond, diamond + 50)
        edit((s) => {
            s.player.attr_infos.attrs.find((r) => r.attr_id === 3).attr_val = '60'
        })
        const repeat = f.reply('StaminaBoxGet', f.call('StaminaBoxGet', { box_id: box.id, times: 2 }))
        assert.equal(balance(), 0, 'a later double claim pays the configured30 per share')
        assert.equal(repeat.reward.rewards.find((r) => r.itemtype === 10 && r.itemid === 10).itemnum, 600)
        assert.equal(repeat.reward.rewards.find((r) => r.itemtype === 10 && r.itemid === 11).itemnum, 300)
        const legacy = structuredClone(f.state())
        delete legacy.entrust.records[4].first_reward_claimed
        assert.equal(firstEntrustChestFree(legacy, f.run(), box), false, 'unproven legacy history is not reset to free')
        assert.equal(
            firstEntrustChestFree(
                f.state(),
                { kind: 'material', entrust_id: 10201 },
                f.catalog.chest(10201, 'material'),
            ),
            false,
        )
    } finally {
        f.close()
    }
})
