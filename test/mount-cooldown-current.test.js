import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLifecycleFixture, mountTables, mountProtocol as protocol } from './mount-lifecycle-fixture.js'

test('9117 defers mount charges until the new actor reports a passive or watched attributes', () => {
    const f = mountLifecycleFixture('mount-charge-recovery')
    try {
        f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 500296 1').toString('base64') }] })
        const guid = f.guid(500296)
        const id = 50029616
        const begin = f.time.now * 1000
        let elapsed = 0
        f.game.arenaClockMs = () => begin + elapsed
        const cast = (skill_id, slot, segment, duration, source_type = 0) =>
            f.call('SkillStart', {
                unit_id: guid,
                skill: {
                    skill_id,
                    slot,
                    begin_time: String(begin + elapsed),
                    cd_time_p: String(begin + elapsed + duration),
                    segment,
                },
                op_time: String(begin + elapsed),
                verify_info: {
                    source_type,
                    source_id: source_type ? '63000102' : '0',
                    battle_index: '0',
                    related_index: '0',
                },
            })
        const row = (packets) =>
            packets
                .filter((p) => p.id === 10800)
                .map((p) => protocol.decode(protocol.byId.get(10800).rsp, p.payload))
                .find((packet) => packet.guid === guid)
                ?.skill_info.find((skill) => skill.skill_id === id)
        const report = () =>
            f.call('StateUpdate', {
                attribute_list: { infos: [{ uuid: guid, attributes: [{ key: 1, i32_value: 1 }] }] },
            })
        f.mount(guid)
        cast(id, 756, 2, 2000)
        elapsed = 250
        assert.equal(row(f.leave()), undefined)
        assert.equal(row(f.mount(guid)), undefined)
        assert.equal(row(cast(19900150, 0, 0, 0, 2)), undefined, 'a farm skill is not a mount passive')
        const partial = row(cast(630002, 0, 0, 0, 2))
        assert.equal(partial?.segment, 2)
        assert.equal(partial.cd_time_p, '0')
        assert.equal(row(report()), undefined, 'one notice per ride')
        elapsed = 450
        cast(id, 756, 1, 2000)
        elapsed = 750
        cast(id, 756, 0, 2000)
        f.leave()
        f.mount(guid)
        elapsed = 850
        const empty = row(report())
        assert.equal(empty?.segment, 0)
        assert.equal(empty.cd_time_p, String(begin + 2750))
        assert.equal(row(report()), undefined)
        f.leave()
        f.mount(guid)
        f.leave()
        assert.equal(row(report()), undefined, 'stale report after dismount')
        elapsed = 2900
        f.mount(guid)
        const full = row(report())
        assert.equal(full?.segment, 3)
        assert.equal(full.cd_time_p, '0')
    } finally {
        f.store.close()
    }
})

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
