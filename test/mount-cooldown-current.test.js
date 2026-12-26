import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLifecycleFixture, mountTables, mountProtocol as protocol } from './mount-lifecycle-fixture.js'

test('9117 keeps a 11100 mount skill deadline through leave and remount without clearing unknown cooldowns', () => {
    const f = mountLifecycleFixture('mount-skill-cooldown')
    try {
        const guid = f.guid(500026)
        const [slot, skill_id] = mountTables.find('pet', 500026).mountSkill.split('#').map(Number)
        const begin = f.time.now * 1000
        const deadline = begin + mountTables.get('skillsub_logic').find((s) => s.skillId === skill_id).mountCoolDown
        const row = (packets) => {
            const updates = packets.filter((p) => p.id === 10800)
            assert.equal(updates.length, 1)
            assert(packets.indexOf(updates[0]) < packets.findIndex((p) => p.id === 9117))
            const info = protocol.decode(protocol.byId.get(10800).rsp, updates[0].payload)
            assert.equal(info.guid, guid)
            assert.equal(info.force_flush, false)
            assert(!info.skill_info.some((s) => s.skill_id === 51020026), 'exclude the duel passive')
            return info.skill_info.find((s) => s.skill_id === skill_id)
        }
        assert.equal(row(f.mount()), undefined)
        const cast = {
            unit_id: guid,
            skill: { skill_id, slot, begin_time: String(begin), cd_time_p: String(deadline), segment: 0 },
            op_time: String(begin),
            verify_info: { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' },
        }
        f.call('SkillStart', cast)
        f.call('SkillStop', {
            unit_id: guid,
            skill_id: String(skill_id),
            op_time: String(begin + 10),
            verify_info: cast.verify_info,
        })
        f.time.now++
        assert.equal(row(f.leave())?.cd_time_p, String(deadline))
        assert.equal(row(f.mount())?.cd_time_p, String(deadline))
        f.time.now = Math.ceil(deadline / 1000)
        assert.equal(row(f.leave())?.cd_time_p, '0')
    } finally {
        f.store.close()
    }
})
