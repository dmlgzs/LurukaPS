import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('10731 publishes 10732 for the trial hero and handles independent shield hits and removal', () => {
    const f = qualifiedGrowupFixture('trial-shields-current')
    try {
        const trial = { activity_id: 60002, trial_id: 111 }
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60002].growup.cur_growup_trail_stage = 1
        })
        f.call('SelectCultTrial', trial)
        f.call('EnterCultTrial', trial)
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        const state = f.state(),
            uuid = state.cultTrial.heroes[0].guid
        const hp = () => f.state().player.heros_info.battle_infos.find((r) => r.hero_id === uuid)?.hp
        const start = hp()
        assert.equal(BigInt(uuid) >> 56n, 5n)
        assert(start > 0)
        const shields = () => f.state().combat.shields?.[uuid]
        const send = (id, val) => f.call('ShieldInfo', { uuid, shield: [{ id, val }] })
        const decode = (frames, id) =>
            f.protocol.decode(f.protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
        const encode = f.protocol.encode
        const fail = (id, action) => {
            const before = f.state()
            f.protocol.encode = function (type, ...args) {
                if (type === this.byId.get(id).rsp) throw Error('shield codec rollback')
                return encode.call(this, type, ...args)
            }
            try {
                assert.throws(action, /shield codec rollback/)
            } finally {
                f.protocol.encode = encode
            }
            assert.deepEqual(f.state(), before)
        }
        fail(10732, () => send(1, 1891))
        const first = send(1, 1891)
        assert(!first.some((p) => p.id === 10731))
        assert.deepEqual(decode(first, 10732), { uuid, shield: [{ id: 1, val: 1891 }] })
        assert.deepEqual(decode(send(2, 700), 10732), { uuid, shield: [{ id: 2, val: 700 }] })
        assert.deepEqual(shields(), [
            { id: 1, val: 1891 },
            { id: 2, val: 700 },
        ])
        assert.throws(() => send(3, -1), { code: ErrorCode.InvalidArgument })
        // Official 20261219192045, rows 3343/3344. The two absorbed
        // hits have distinct damage indices and no HP damage.
        const hit = () =>
            f.call('BattleInfoReduce', {
                base_time: String(f.game.clock() * 1000),
                uint64_dic: [uuid],
                battle_info: [180, 181].map((dmg_inc_id) => ({
                    hurt_info: {
                        from_id: '0',
                        tar_id: '1',
                        dmg_inc_id,
                        hp_change: 0,
                        shield_chg: [{ id: 1, val: -34 }],
                    },
                })),
            })
        fail(10706, hit)
        const response = hit()
        assert.equal(hp(), start)
        assert(!response.some((p) => p.id === 10732))
        assert.deepEqual(
            decode(response, 10706).battle_info.map((row) => row.hurt_info.shield_chg[0].val),
            [-34, -34],
        )
        assert.deepEqual(shields(), [
            { id: 1, val: 1823 },
            { id: 2, val: 700 },
        ])
        hit()
        assert.equal(shields()[0].val, 1823)
        f.call('ShieldInfoDel', { uuid, shield_id: [1] })
        assert.deepEqual(shields(), [{ id: 2, val: 700 }])
        send(2, 0)
        assert.equal(shields(), undefined)
    } finally {
        f.store.close()
    }
})
