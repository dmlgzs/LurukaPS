import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaTiming } from '../src/npc-kibo-clock.js'

test('current501 hard trainer resumes ordered deployment after the guide-controlled second pet', () => {
    const f = npc501Fixture('npc501-hard-deployment-current')
    const enemies = () => Object.values(f.state().combat.npcDuel.actors).filter((actor) => actor.camp === 2)
    const fighting = () => enemies().filter((actor) => f.state().combat.npcDuel.in_fight[actor.uuid])
    const hp = () => Object.fromEntries(Object.entries(f.state().combat.entities).map(([id, actor]) => [id, actor.hp]))
    try {
        assert.equal(f.duel.behaviortree, 'Config/Battle/BehaviorTree/ast_battleKiboRing_npc_hard.asset')
        assert.equal(f.duel.KiboNumber, 3)
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        // The current501 guide uses trainer-only control1; pet decisions remain
        // independent. This checks its actual messages, not a full guide replay.
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        assert.equal(enemies().length, 8)
        assert.equal(fighting().length, 1)
        const run = f.state().combat.npcDuel
        const second = enemies().find((actor) => actor.config_id === 500072)
        assert(second && !run.in_fight[second.uuid])
        // The first deployment paid the initial point. The guide's later
        // second-card request must use real recovered resources.
        f.advance(arenaTiming(f.tables, f.duel.id).schedule[0].interval * 1000)
        f.tick()
        f.call('PVEEnemySummonReq', {
            pet_guid: second.uuid,
            pos: run.positions.enemySummon.pos,
            angle: run.positions.enemySummon.angle,
        })
        assert.equal(fighting().length, 2)
        const beforeHp = hp()
        const readyTiming = arenaTiming(f.tables, f.duel.id)
        const wait = Math.max(300, readyTiming.gcd + 300, readyTiming.schedule[0].interval * 1000)
        f.advance(wait)
        f.tick()
        assert.equal(fighting().length, 2, 'guide stop must not be bypassed by the hard profile')
        assert(
            f.state().combat.npcDuel.energy[2].points >= 100,
            'wait for actual action-point recovery before resuming',
        )
        const expected = enemies()
            .sort((a, b) => a.slot - b.slot)
            .find((actor) => !f.state().combat.npcDuel.in_fight[actor.uuid])
        assert(expected)
        f.call('ControlMapAI', { control_type: 1, status: 2 })
        f.advance(100)
        const before = f.state(),
            sql = f.sql(),
            sequences = f.sequences()
        const encode = f.protocol.encode
        let injected = false
        f.protocol.encode = function (name, value) {
            if (name === f.protocol.byName.get('SCProtoKiboInFightChange').rsp) {
                injected = true
                throw Error('npc-hard-summon-codec')
            }
            return encode.call(this, name, value)
        }
        try {
            assert.throws(() => f.tick(), /npc-hard-summon-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert(injected, 'a current hard trainer must attempt the next real deployment')
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), sql)
        assert.deepEqual(f.sequences(), sequences)
        const packets = f.tick()
        assert.equal(fighting().length, 3)
        const change = f.decode(packets, 'SCProtoKiboInFightChange').flatMap((packet) => packet.changes)
        assert(change.some((item) => item.kibo_guid === expected.uuid && item.in_fight))
        const after = f.state().combat.npcDuel
        assert(after.ai_next_at >= f.nowMs + 100 && after.ai_next_at <= f.nowMs + 200)
        const timing = arenaTiming(f.tables, f.duel.id)
        const previousEnergy = before.combat.npcDuel.energy[2]
        const elapsed = previousEnergy.at - after.regular_started_at,
            segment = timing.schedule.findLast((row) => row.at <= elapsed),
            next = timing.schedule.find((row) => row.at > segment.at)
        assert(
            f.nowMs / 1000 - after.regular_started_at < (next?.at ?? Infinity),
            'the checked recovery interval stays inside one current phase',
        )
        const recovered = Math.min(
            timing.max,
            previousEnergy.points + ((f.nowMs / 1000 - previousEnergy.at) * 100) / segment.interval,
        )
        assert(
            Math.abs(after.energy[2].points - (recovered - 100)) < 1e-6,
            'one ring card costs one point after recovery',
        )
        assert.deepEqual(hp(), beforeHp, 'deployment must not fabricate damage or deaths')
        assert(!after.result)
        f.advance(250)
        assert.equal(f.decode(f.tick(), 'SCProtoKiboInFightChange').length, 0, 'healthy full field is not replaced')
        assert.equal(fighting().length, f.duel.KiboNumber)
        f.store.flushPending()
        assert.equal(fighting().length, 3)
    } finally {
        f.close()
    }
})
