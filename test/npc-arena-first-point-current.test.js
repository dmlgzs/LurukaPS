import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('first deployment debits the initial point after REGULAR without GCD and cannot grant a free second pet', () => {
    const f = npc501Fixture('duel-first-point-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('MultiCampaignPlayerLoaded')
        f.call('MultiCampaignPlayerLoadFinish')
        const self = Object.values(f.state().combat.npcDuel.actors).filter((a) => a.camp === 1)
        f.call('KiboDuelArenaSetFirstReq', { pet_guid: self[0].source_guid })
        f.call('KiboDuelArenaFirstConfirmReq')
        f.advance(Math.round(f.state().combat.npcDuel.intro_until * 1000 - f.nowMs))
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, value, ...args) {
                if (type === f.protocol.byId.get(11814).rsp && value.current_points === 0)
                    throw Error('first-point-codec')
                return encode.call(this, type, value, ...args)
            }
            assert.throws(() => f.tick(), /first-point-codec/)
            assert.deepEqual(f.state(), before, 'failed initial debit/deployment stays in the intro')
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.tick(),
            points = f.decode(packets, 'SCProtoKiboDuelArenaActionPointSync'),
            status = packets.findIndex((p) => p.id === 11800),
            spawn = packets.findIndex((p) => p.id === 11811),
            run = () => f.state().combat.npcDuel
        assert(status >= 0 && status < spawn, 'native HUD enters REGULAR before the first in-fight transition')
        assert.deepEqual(
            points.map((p) => p.current_points),
            [100, 0, 0],
        )
        const seconds = Number(
            f.duel.cost
                .split('|')
                .find((pair) => pair.startsWith('306#'))
                .split('#')[1],
        )
        assert.deepEqual(
            points.map((p) => Number(p.next_recover_time)),
            [f.nowMs, f.nowMs, f.nowMs + seconds * 1000],
        )
        assert.equal(run().energy[1].points, 0)
        assert.equal(run().energy[2].points, 0)
        assert.equal(run().gcd_until[1], 0)
        assert.equal(f.decode(packets, 'SCProtoKiboDuelArenaCardInfoSync')[0].global_cd_endtime, '0')
        f.tick()
        assert.equal(run().energy[1].points, 0, 'duplicate tick never repays the first-card debit')
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        const summon = {
                pet_guid: self[1].uuid,
                source_pet_guid: self[1].source_guid,
                pos: run().positions.selfSummon.pos,
                angle: run().positions.selfSummon.angle,
            },
            reject = () =>
                assert.throws(
                    () => f.call('KiboDuelArenaSummonReq', summon),
                    (e) => e.code === ErrorCode.KiboDuelArenaPointNotEnough,
                )
        reject()
        assert(!run().in_fight[self[1].uuid])
        f.advance(14999)
        f.tick()
        reject()
        f.advance(1)
        f.tick()
        assert.equal(run().energy[1].points, 100)
        const summoned = f.call('KiboDuelArenaSummonReq', summon)
        const debit = f.decode(summoned, 'SCProtoKiboDuelArenaActionPointSync')
        assert.deepEqual(
            debit.map((p) => [p.current_points, p.next_recover_time]),
            [[0, String(f.nowMs + seconds * 1000)]],
        )
        assert.deepEqual(
            summoned.map((p) => p.id).filter((id) => [11814, 11876, 11804].includes(id)),
            [11814, 11876, 11804],
        )
        assert.equal(run().energy[1].points, 0)
        assert.equal(run().gcd_until[1], f.nowMs + 1000, 'ordinary deployment retains its configured GCD')
        // A paid summon can play 11876 before 11811 actually puts it on the field.
        if (f.decode(summoned, 'SCProtoSummonTimelinePlaySync').some((row) => row.play)) {
            const pending = run().summon_perform
            assert.equal(pending.actor_uuid, self[1].uuid)
            assert(!run().in_fight[self[1].uuid])
            f.advance(pending.end_ms - f.nowMs)
            f.tick()
        }
        assert(run().in_fight[self[1].uuid])
    } finally {
        f.close()
    }
})
