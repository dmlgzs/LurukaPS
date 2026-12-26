import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { heroSkillSlotBindings } from '../src/battle.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'

test('charged11100 keeps the first recharge phase and restores0/1/full through warm11904 rather than cold9151', () => {
    const f = materialServerFixture('charge-cooldown-recovery-current')
    try {
        f.store.transact(f.state().player.basic_info.id, 0, (state) => {
            fundCurrentCombatActors(f.tables, state, { heroes: [108002] })
            const manager = state.player.group_mgrs.find((m) => m.type === 1),
                group = manager.groups.find((g) => g.id === manager.cur_group),
                hero = state.player.heros_info.heros.find((h) => h.conf_id === 108002)
            group.heros[0].hero_id = hero.guid
            group.control = hero.guid
        })
        const state = f.state(),
            manager = state.player.group_mgrs.find((m) => m.type === 1),
            guid = manager.groups.find((g) => g.id === manager.cur_group).control,
            hero = state.player.heros_info.heros.find((h) => h.guid === guid),
            logic = new Map(f.tables.get('skillsub_logic').map((s) => [s.skillId, s])),
            binding = [...heroSkillSlotBindings(f.tables, state, hero)].find(([id]) => {
                const row = logic.get(id)
                return (
                    row?.coolDownCount >= 2 &&
                    row.coolDownCountDefault === row.coolDownCount &&
                    row.coolDownHint === 0 &&
                    row.coolDown > 1000
                )
            })
        assert(binding, 'current published roster has a real sequential charge skill')
        const [id, slots] = binding,
            max = logic.get(id).coolDownCount,
            duration = logic.get(id).coolDown,
            begin = 1800000000000,
            decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
            row = (packets) =>
                packets
                    .filter((p) => p.id === 10800)
                    .map(decode)
                    .find((p) => p.guid === guid)
                    ?.skill_info.find((s) => s.skill_id === id),
            cast = (offset, count) => ({
                unit_id: guid,
                skill: {
                    skill_id: id,
                    slot: [...slots][0],
                    begin_time: String(begin + offset),
                    cd_time_p: String(begin + offset + duration),
                    segment: count,
                },
                op_time: String(begin + offset),
                verify_info: { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' },
            }),
            warm = () => row(f.call('RequestHeroElement', { u64s: [guid] }))
        for (let used = 1; used <= max; used++) {
            if (used > 1) f.advanceMs(100)
            f.call('SkillStart', cast((used - 1) * 100, max - used))
        }
        const saved = f.state().combat.heroCooldowns.actors[guid][id]
        assert.equal(saved.cd_time_p, String(begin + duration), 'later casts do not restart a running charge cycle')
        assert.equal(saved.charge_count, 0)
        f.call('SkillStart', cast(0, max - 1))
        assert.equal(f.state().combat.heroCooldowns.actors[guid][id].charge_count, 0, 'old11100 cannot refund a charge')
        f.login()
        assert.equal(row(f.call('MapLoadFinish')), undefined, '9151 is not proof that the actor skill exists')
        assert.equal(warm().segment, 0, 'native warm10800 accepts zero without default-count fallback')
        assert.equal(warm().cd_time_p, String(begin + duration))
        const elapsed = (max - 1) * 100
        f.advanceMs(duration - elapsed)
        assert.equal(warm().segment, 1, 'one boundary replenishes one charge, not the whole magazine')
        assert.equal(warm().cd_time_p, String(begin + duration * 2))
        f.call('GamePause', { operate: true, game_time: String(begin + duration) })
        f.advanceMs(3000)
        assert.equal(warm().segment, 1, 'pause also freezes later boundaries after the first one expired')
        assert.equal(warm().cd_time_p, String(begin + duration * 2 + 3000))
        f.call('GamePause', { operate: false, game_time: String(begin + duration + 3000) })
        f.advanceMs(duration * (max - 1))
        assert.equal(warm().segment, max)
        assert.equal(warm().cd_time_p, '0')
        assert.equal(warm().cd, 0)
        f.call('SkillStart', cast(duration * max + 3000, max - 1))
        const nextEnd = begin + duration * (max + 1) + 3000
        assert.equal(warm().cd_time_p, String(nextEnd), 'casting after full recovery starts a new cycle')
        assert.equal(warm().segment, max - 1)
        // Attribute watchers also run after native system initialization. A
        // pending recovery is consumed once, even if only attributes are sent.
        f.call('MapLoadFinish')
        const report = { attribute_list: { infos: [{ uuid: guid, attributes: [{ key: 1, i32_value: 1 }] }] } }
        f.call('StateUpdate', {})
        const pending = f.state()
        assert(f.store.pending.has(pending.player.basic_info.id))
        assert(pending.combat.heroCooldowns.pending_charges[guid])
        const unrelated = {
            attribute_list: {
                infos: [
                    { uuid: '1', attributes: [{ key: 1, i32_value: 1 }] },
                    { uuid: guid, attributes: [] },
                ],
            },
        }
        assert.equal(row(f.call('StateUpdate', unrelated)), undefined)
        assert(f.state().combat.heroCooldowns.pending_charges[guid])
        assert.throws(
            () =>
                f.call('StateUpdate', {
                    ...report,
                    move_msg: { map_id: pending.world.map_id, move: [{ uuid: guid, info: { pos: { x: 100000000 } } }] },
                }),
            /Invalid coordinates/,
        )
        assert(
            f.state().combat.heroCooldowns.pending_charges[guid],
            'rejected movement must not consume the queued recovery',
        )
        assert.equal(row(f.call('StateUpdate', report)).segment, max - 1)
        assert.equal(f.state().combat.heroCooldowns.pending_charges, undefined)
        assert.equal(row(f.call('StateUpdate', report)), undefined)
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10800).rsp) throw Error('charge-recovery-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => warm(), /charge-recovery-codec/)
            assert.deepEqual(f.state(), before, 'failed warm sync rolls back together with11904')
        } finally {
            f.protocol.encode = encode
        }
    } finally {
        f.close()
    }
})
