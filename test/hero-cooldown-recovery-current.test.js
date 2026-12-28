import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { heroSkillSlotBindings } from '../src/battle.js'

test('accepted noncharge hero cooldown survives11102, pause and reconnect then recovers through9151 without resetting other skills', () => {
    const f = materialServerFixture('hero-cooldown-recovery-current')
    try {
        const state = f.state(),
            manager = state.player.group_mgrs.find((m) => m.type === 1),
            guid = manager.groups.find((g) => g.id === manager.cur_group).control,
            hero = state.player.heros_info.heros.find((h) => h.guid === guid),
            bindings = heroSkillSlotBindings(f.tables, state, hero),
            logic = new Map(f.tables.get('skillsub_logic').map((s) => [s.skillId, s])),
            skill = [...bindings].find(([id]) => logic.get(id)?.coolDownCount === 0 && logic.get(id).coolDown > 0),
            charged = [...bindings].find(([id]) => logic.get(id)?.coolDownCount > 0 && logic.get(id).coolDownHint > 0)
        assert(skill && charged)
        const [id, slots] = skill,
            duration = logic.get(id).coolDown,
            begin = 1800000000000,
            deadline = begin + duration,
            cast = {
                unit_id: guid,
                skill: {
                    skill_id: id,
                    slot: [...slots][0],
                    begin_time: String(begin),
                    cd_time_p: String(deadline),
                    segment: 0,
                },
                op_time: String(begin),
                verify_info: { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' },
            },
            decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
            cooldown = (packets) =>
                packets
                    .filter((p) => p.id === 10800)
                    .map(decode)
                    .find((r) => r.guid === guid),
            row = (packets) => cooldown(packets)?.skill_info.find((s) => s.skill_id === id)
        f.call('SkillStart', cast)
        f.call('SkillStop', {
            unit_id: guid,
            skill_id: String(id),
            op_time: String(begin + 100),
            verify_info: cast.verify_info,
        })
        assert.equal(f.state().combat.skills[guid], undefined, 'the action itself still ends normally')
        assert.equal(f.state().combat.heroCooldowns.actors[guid][id].cd_time_p, String(deadline))
        f.advanceMs(500)
        const recovered = f.call('MapLoadFinish')
        assert.equal(row(recovered).cd_time_p, String(deadline))
        assert.equal(cooldown(recovered).force_flush, false)
        assert.equal(row(recovered).segment, 0)
        f.call('GamePause', { operate: true, game_time: String(begin + 500) })
        f.advanceMs(3000)
        assert.equal(
            row(f.call('MapLoadFinish')).cd_time_p,
            String(deadline + 3000),
            'an ongoing pause preserves remaining cooldown',
        )
        f.call('GamePause', { operate: false, game_time: String(begin + 3500) })
        assert.equal(f.state().combat.heroCooldowns.actors[guid][id].cd_time_p, String(deadline + 3000))
        f.login()
        assert.equal(row(f.call('MapLoadFinish')).cd_time_p, String(deadline + 3000))
        const before = structuredClone(f.state()),
            pending = structuredClone([...f.store.pending]),
            sql = () => f.store.db.prepare('SELECT revision,state FROM players').get(),
            oldSql = sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (type === f.protocol.byId.get(10800).rsp) throw Error('hero-cooldown-sync-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.call('MapLoadFinish'), /hero-cooldown-sync-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual([...f.store.pending], pending)
            assert.deepEqual(sql(), oldSql)
        } finally {
            f.protocol.encode = encode
        }
        // A duplicate accepted cast cannot undo the pause adjustment.
        f.call('SkillStart', cast)
        assert.equal(f.state().combat.heroCooldowns.actors[guid][id].cd_time_p, String(deadline + 3000))
        const [chargeId, chargeSlots] = charged
        f.call('SkillStart', {
            ...cast,
            skill: {
                skill_id: chargeId,
                slot: [...chargeSlots][0],
                begin_time: String(begin + 3500),
                cd_time_p: String(begin + 4500),
                segment: 1,
            },
        })
        assert(
            !cooldown(f.call('MapLoadFinish')).skill_info.some((s) => s.skill_id === chargeId),
            'unknown charge regeneration is not replaced by stale reported charges',
        )
        f.advanceMs(duration + 4000)
        assert.equal(row(f.call('MapLoadFinish')).cd_time_p, '0', 'a completed ordinary cooldown recovers ready')
        assert.equal(f.state().player.heros_info.heros.find((h) => h.guid === guid).hero_lv, hero.hero_lv)
        const account = f.store.db.prepare('SELECT account_id FROM players').get().account_id
        f.store.transact(account, 0, (s) => {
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
        f.call('EnterEntrust', { entrust_id: 4 })
        assert.equal(
            f.state().combat.heroCooldowns,
            undefined,
            'the existing approved fresh-scene reset retires this ledger',
        )
        assert(!f.call('MapLoadFinish').some((p) => p.id === 10800), 'no old cooldown is imported into the new dungeon')
    } finally {
        f.close()
    }
})
