import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import {
    fundCurrentCombatActors,
    qualifyCurrentCombatWorld,
    currentFixedGroup,
} from './combat-normal-current-fixture.js'
import { heroSkillSlotBindings } from '../src/battle.js'

test('natural SP ticks without10705 and settles control, pause, ultimate and reconnect boundaries atomically', () => {
    const f = materialServerFixture('combat-energy-lifecycle-current')
    try {
        let ids, enemy
        const account = f.state().player.basic_info.id,
            sp = () => ids.map((id) => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === id).sp),
            total = () =>
                sp().map(
                    (v, i) =>
                        v +
                        ((f.state().combat.energyRemainders[ids[i]] ?? 0) +
                            (f.state().combat.energyNaturalRemainders?.[ids[i]] ?? 0)) /
                            1000,
                ),
            relation = (inc) =>
                f.call('PlayerHatredIncSync', { inc, info: { id: String(account), target_obj_ids: [enemy] } })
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
                        [110, 10000],
                        [226, 5000],
                        [227, 0],
                    ].map(([attrId, value]) => ({ attrId, attr_values: [{ attr_type: 6, value }] })),
                },
            })),
        })
        relation(true)
        f.advanceMs(500)
        assert(!f.tick().some((p) => p.id === 10009), 'no SP-only tick packet before a whole point is due')
        f.advanceMs(4500)
        f.call('SwitchWorldGroupControl', { type: 1, control: ids[1] })
        assert.deepEqual(total(), [5, 2.5], 'old role rates settle before5983 changes the control')
        f.advanceMs(5000)
        assert(
            f.tick().some((p) => p.id === 10009),
            'ordinary idle combat gets an authoritative SP notification without10705',
        )
        assert.deepEqual(total(), [7.5, 7.5], 'five seconds in each role are not ten seconds in the new role')
        f.advanceMs(500)
        f.call('GamePause', { operate: true, game_time: '1800000010500' })
        assert.deepEqual(total(), [7.75, 8], 'pause settles the millisecond interval preceding it')
        f.advanceMs(20000)
        assert(!f.tick().some((p) => p.id === 10009))
        f.call('GamePause', { operate: false, game_time: '1800000030500' })
        assert.deepEqual(total(), [7.75, 8], 'resume after no battle reports does not credit paused time')
        f.advanceMs(500)
        f.tick()
        assert.deepEqual(total(), [8, 8.5])
        f.advanceMs(1000)
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            sql = f.store.db.prepare('SELECT revision,state FROM players').get(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10009).rsp) throw Error('energy-tick-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.tick(), /energy-tick-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
            assert.deepEqual(f.store.db.prepare('SELECT revision,state FROM players').get(), sql)
        } finally {
            f.protocol.encode = encode
        }
        f.tick()
        assert.deepEqual(total(), [8.5, 9.5])
        f.advanceMs(35000)
        f.tick()
        assert.deepEqual(total(), [26, 44.5], 'an observed online battle interval is not truncated to30 seconds')
        f.store.transact(account, 0, (state) => {
            state.player.heros_info.battle_infos.find((h) => h.hero_id === ids[1]).sp = 100
            state.combat.energyRemainders[ids[1]] = 0
        })
        const hero = f.state().player.heros_info.heros.find((h) => h.guid === ids[1]),
            [skillId] = [...heroSkillSlotBindings(f.tables, f.state(), hero)].find(([, slots]) => slots.has(4))
        f.advanceMs(5000)
        f.call('SkillStart', {
            unit_id: ids[1],
            skill: { skill_id: skillId, slot: 4 },
            op_time: '1800000072000',
            verify_info: { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' },
        })
        assert.equal(sp()[1], 0)
        f.advanceMs(1000)
        f.tick()
        assert.equal(total()[1], 1, 'pre-cast elapsed time cannot immediately refill the consumed ultimate')
        relation(false)
        const out = total()
        f.advanceMs(20000)
        f.tick()
        assert.deepEqual(total(), out)
        relation(true)
        const online = sp()
        f.login()
        f.advanceMs(120000)
        f.tick()
        assert.deepEqual(sp(), online, 'offline time does not retain the previous online energy clock')
        f.call('MapLoadFinish')
        assert.deepEqual(sp(), online, 'scene-ready arms recovery without backfilling the disconnected interval')
    } finally {
        f.close()
    }
})
