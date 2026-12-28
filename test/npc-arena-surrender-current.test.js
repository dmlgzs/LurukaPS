import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('11710 surrender exits immediately without a kill camera, rewards or duplicate settlement', () => {
    const f = npcArenaFixture('duel-surrender-current', 1003)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.advance(14000)
        f.store.transact(f.session.id, 0, (state) => {
            const run = state.combat.npcDuel
            for (const entry of Object.values(run.in_fight)) entry.move.pos = { ...run.positions.selfSummon.pos }
        })
        const starts = f.decode(f.tick(), 'SCProtoSkillStartSync')
        assert.equal(starts.length, 2)
        const [finished, active] = starts
        f.call('SkillStop', { unit_id: finished.unit_id, skill_id: finished.skill.skill_id, op_time: String(f.nowMs) })
        f.call('GamePause', { operate: true, game_time: String(f.nowMs) })
        f.advance(2000)
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            let results = 0
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11806).rsp && ++results === 2) throw Error('surrender-exit-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('KiboDuelSurrender'), /surrender-exit-codec/)
            assert.deepEqual(f.state(), before, 'a late EXIT encoding failure rolls back the surrender')
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('KiboDuelSurrender'),
            stages = f.decode(packets, 'SCProtoKiboDuelArenaInfoSync'),
            results = f.decode(packets, 'SCProtoKiboDuelArenaResultInfoSync'),
            story = f.decode(packets, 'SCProtoKiboDuelArenaStingerInfoSync')[0],
            run = f.state().combat.npcDuel
        const replyIndex = packets.findIndex((packet) => packet.id === 11710),
            resultIndex = packets.findIndex((packet) => packet.id === 11806)
        assert(replyIndex >= 0 && replyIndex < resultIndex, 'masked11710 completes before the result page is driven')
        const stops = f.decode(packets, 'CSProtoSkillStopSync')
        assert.deepEqual(stops, [
            { unit_id: active.unit_id, skill_id: active.skill.skill_id, op_time: String(f.nowMs) },
        ])
        assert(run.arena_casts[active.unit_id].ended)
        assert.equal(f.state().combat.skills[active.unit_id], undefined)
        assert.deepEqual(
            stages.map((stage) => stage.status),
            [5, 6, 7],
        )
        assert(stages.every((stage) => stage.status_endtime === '0'))
        assert.equal(story.stage, '3')
        assert(BigInt(story.end_time) * 1000n <= BigInt(f.nowMs))
        assert.equal(results.length, 2)
        assert.deepEqual(results[0], results[1])
        assert.equal(results[0].result, 2)
        assert.equal(results[0].reason, 3)
        assert.equal(results[0].clearance_time, '14', 'paused time is not battle time')
        assert.equal(run.exit_at * 1000, f.nowMs)
        assert.equal(f.state().multiCampaign.arena_status, 7)
        assert(!packets.some((packet) => packet.id === 10757), 'surrender does not invent a terminal kill')
        assert.deepEqual(run.reward_receipt.rewards, [])
        assert.deepEqual(run.reward_receipt.pet_exp, [])
        assert.deepEqual(f.state().kiboDuelRecords, before.kiboDuelRecords)
        const receipt = structuredClone(run.reward_receipt)
        const duplicate = f.call('KiboDuelSurrender')
        assert.equal(f.decode(duplicate, 'CSProtoSkillStopSync').length, 0)
        assert.equal(f.decode(duplicate, 'SCProtoKiboDuelArenaResultInfoSync').length, 0)
        assert.equal(f.decode(duplicate, 'SCProtoKiboDuelArenaInfoSync').length, 0)
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt, receipt)
        assert.equal(f.tick().length, 0)
    } finally {
        f.close()
    }
})
