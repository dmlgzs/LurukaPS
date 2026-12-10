import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import {
    fundCurrentCombatActors,
    qualifyCurrentCombatWorld,
    currentFixedGroup,
} from './combat-normal-current-fixture.js'

test('fast SP delivery follows official2.4/4.8 second thresholds without per-frame profile reads or duplicate1s ticks', () => {
    const f = materialServerFixture('combat-energy-delivery-current')
    try {
        const account = f.state().player.basic_info.id,
            session = { entered: true, id: account }
        let ids, enemy
        const sp = () => ids.map((id) => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === id).sp),
            fast = () => f.game.tickCombatEnergy(account, session)
        f.store.transact(account, 0, (state) => {
            qualifyCurrentCombatWorld(f.tables, state)
            fundCurrentCombatActors(f.tables, state, { heroes: [108001] })
            ids = [
                state.player.heros_info.heros[0].guid,
                state.player.heros_info.heros.find((h) => h.conf_id === 108001).guid,
            ]
            const manager = state.player.group_mgrs.find((m) => m.type === 1),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.control = ids[0]
            group.heros = ids.map((hero_id) => ({ hero_id, pet_id: '0' }))
            for (const h of state.player.heros_info.battle_infos) if (ids.includes(h.hero_id)) h.sp = 0
            enemy = currentFixedGroup(f.tables, state).ids[0]
        })
        f.call('BattleInfoReduce', {
            base_time: '1800000000000',
            battle_info: ids.map((uuid) => ({
                attr_change: {
                    uuid,
                    attrButeInfos: [
                        [110, 4170],
                        [226, 2084],
                        [227, 0],
                    ].map(([attrId, value]) => ({ attrId, attr_values: [{ attr_type: 6, value }] })),
                },
            })),
        })
        f.call('PlayerHatredIncSync', { inc: true, info: { id: String(account), target_obj_ids: [enemy] } })
        assert.equal(fast().length, 0)
        f.advanceMs(2300)
        assert.equal(fast().length, 0)
        f.advanceMs(100)
        assert(fast().some((p) => p.id === 10009))
        assert.deepEqual(sp(), [1, 0])
        f.advanceMs(2300)
        assert.equal(fast().length, 0)
        f.advanceMs(100)
        fast()
        assert.deepEqual(sp(), [2, 1], 'natural front/back cadence matches the clean official observation')
        f.tick()
        assert.deepEqual(sp(), [2, 1], 'the existing1s fallback cannot settle the same interval twice')
        const read = f.store.read
        let reads = 0
        try {
            f.store.read = function (...args) {
                reads++
                return read.apply(this, args)
            }
            for (let poll = 0; poll < 20; poll++) {
                f.advanceMs(16)
                assert.equal(fast().length, 0)
            }
            assert.equal(reads, 1, 'only the first fast poll arms a cached scalar deadline')
        } finally {
            f.store.read = read
        }
        f.advanceMs(2080)
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10009).rsp) throw Error('fast-sp-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(fast, /fast-sp-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
            assert.equal(session.combatEnergyWakeMs, 0, 'a failed due update remains immediately retryable')
        } finally {
            f.protocol.encode = encode
        }
        fast()
        assert.deepEqual(sp(), [3, 1])
    } finally {
        f.close()
    }
})
