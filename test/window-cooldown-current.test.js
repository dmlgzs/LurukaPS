import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { heroSkillSlotBindings } from '../src/battle.js'

test('windowed dodge restores usable segments, freezes paused time and starts one full cooldown only at zero', () => {
    const f = materialServerFixture('window-cooldown-current', { layoutVersion: 5 })
    try {
        const state = f.state()
        const manager = state.player.group_mgrs.find((m) => m.type === 1)
        const guid = manager.groups.find((g) => g.id === manager.cur_group).control
        const hero = state.player.heros_info.heros.find((h) => h.guid === guid)
        const bindings = heroSkillSlotBindings(f.tables, state, hero)
        const logic = f.tables
            .get('skillsub_logic')
            .find((s) => bindings.has(s.skillId) && s.coolDownCount === 3 && s.coolDownHint === 1200)
        assert(logic)
        let now = 1800000000000
        const advance = (ms) => {
            f.advanceMs(ms)
            now += ms
        }
        const start = (segment, at = now, duration = logic.coolDown) =>
            f.call('SkillStart', {
                unit_id: guid,
                skill: {
                    skill_id: logic.skillId,
                    slot: 0,
                    begin_time: String(at),
                    cd_time_p: String(at + duration),
                    segment,
                },
                op_time: String(at),
                verify_info: { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' },
            })
        const read = (frames) =>
            frames
                .filter((p) => p.id === 10800)
                .map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
                .find((p) => p.guid === guid)
                ?.skill_info.find((s) => s.skill_id === logic.skillId)
        const warm = () => read(f.call('RequestHeroElement', { u64s: [guid] }))
        const check = (segment, deadline = '0') => {
            const row = warm()
            assert(row)
            assert.equal(row.segment, segment)
            assert.equal(row.cd_time_p, deadline)
            if (deadline === '0') assert.equal(row.cd, 0)
        }
        start(2)
        check(2)
        advance(416)
        start(1)
        check(1)
        advance(1200 - 416)
        check(1)
        advance(1)
        check(3)
        const origin = now
        start(2)
        advance(416)
        start(1)
        advance(405)
        start(0, now, 899)
        const deadline = now + 899
        check(0, String(deadline))
        start(2, origin)
        f.login()
        assert.equal(read(f.call('MapLoadFinish')), undefined)
        check(0, String(deadline))
        f.call('GamePause', { operate: true, game_time: String(now) })
        advance(2000)
        check(0, String(deadline + 2000))
        f.call('GamePause', { operate: false, game_time: String(now) })
        advance(898)
        check(0, String(deadline + 2000))
        advance(1)
        check(3)
    } finally {
        f.close()
    }
})
