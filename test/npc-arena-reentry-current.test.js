import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('9510 repeat during combat preserves the current hand, deployment clock and attempt', (t) => {
    const f = npc501Fixture('npc-repeat-current')
    t.after(() => f.close())
    f.prepare()
    const enter = () => f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    enter()
    f.ready()
    f.call('ControlMapAI', { control_type: 1, status: 1 })
    f.advance(15000)
    f.tick()
    const run = f.state().combat.npcDuel
    const actor = Object.values(run.actors).find((a) => a.camp === 1 && !run.in_fight[a.uuid])
    const deployed = f.call('KiboDuelArenaSummonReq', {
        pet_guid: actor.uuid,
        source_pet_guid: actor.source_guid,
        ...run.positions.selfSummon,
    })
    const hand = (packets) => f.decode(packets, 'SCProtoKiboDuelArenaCardInfoSync').at(-1)
    const expected = hand(deployed)
    assert(expected && Number(expected.global_cd_endtime) > f.nowMs)
    assert(!expected.pet_guids.includes(actor.source_guid))
    const packets = enter()
    assert.deepEqual(hand(packets), expected)
    const status = f.decode(packets, 'SCProtoKiboDuelArenaInfoSync').at(-1)
    assert.equal(status.status, 4)
    assert(Number(status.status_elapsed_time) > 0)
    assert.equal(Number(status.status_endtime), Math.ceil(run.end_at))
    assert.equal(Number(f.decode(packets, 'CSProtoKiboDuelFightingInfoSync')[0].start_time), Number(run.start_time))
    assert.equal(f.state().combat.npcDuel.end_at, run.end_at)
})
