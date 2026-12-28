import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { beginArenaPetTimeline, advanceArenaSummonPresentation } from '../src/npc-arena-summon-presentation.js'
import { arenaSpConfig } from '../src/npc-kibo-sp.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'

test('11101 starts the pet timeline with its own freeze window and releases without a second deployment', () => {
    const f = npcArenaFixture('pet-timeline', 1003)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('MultiCampaignPlayerLoaded')
        f.call('MultiCampaignPlayerLoadFinish')
        const run = () => f.state().combat.npcDuel
        const pet = Object.values(run().actors).find((a) => a.camp === 1 && a.config_id === 500244)
        assert(pet)
        f.call('KiboDuelArenaSetFirstReq', { pet_guid: pet.source_guid })
        f.call('KiboDuelArenaFirstConfirmReq')
        f.advance(Math.ceil(run().intro_until * 1000) - f.nowMs)
        f.tick()
        f.store.transact(f.session.id, 0, (s) => {
            const r = s.combat.npcDuel
            for (const entry of Object.values(r.in_fight)) entry.move.pos = { ...r.positions.selfSummon.pos }
            const max = arenaSpConfig(f.tables, pet.config_id).max
            s.combat.entities[pet.uuid].sp = max
            r.pet_sp[pet.uuid] = { milli: max * 1000, at: f.nowMs, lock_until: 0 }
        })
        f.advance(1000)
        const p = f.tick()
        const start = f.decode(p, 'SCProtoSkillStartSync').find((x) => x.unit_id === pet.uuid)
        assert.equal(start.skill.skill_id, 50024405)
        assert.equal(start.skill.play_timeline, true)
        assert.deepEqual(f.decode(p, 'SCProtoKiboDuelSkillPauseSync'), [{ guid: pet.uuid, pause: true }])
        assert(p.findIndex((x) => x.id === 11877) < p.findIndex((x) => x.id === 11101))
        assert.equal(run().summon_perform.end_ms - f.nowMs, 250)
        const paused = f.clocks(p).at(-1)
        f.advance(250)
        const end = f.tick()
        assert.equal(f.clocks(end).at(-1).now_ms, paused.now_ms)
        assert.deepEqual(f.decode(end, 'SCProtoKiboDuelSkillPauseSync'), [{ guid: pet.uuid, pause: false }])
        assert(!end.some((x) => [11811, 11876].includes(x.id)))
        assert.equal(run().summon_perform, undefined)
        assert.equal(run().summon_presentation, undefined)
    } finally {
        f.close()
    }
})
test('delayed pet track follows campaign global, camp and actor cooldowns without consuming skipped attempts', () => {
    const tables = new Tables(configuration().tables)
    const r = {
        map_id: 1,
        duel_id: 1003,
        regular_started_at: 10,
        end_at: 310,
        scores: { 1: 1000, 2: 1000 },
        in_fight: {},
        arena_casts: {},
        actors: { 1: { uuid: '1', camp: 1, config_id: 500258 } },
        pet_sp: { 1: { at: 20250, milli: 0, lock_until: 0 } },
        clock_total_paused_ms: 0,
    }
    const c = {
        tables,
        now: 20,
        state: { world: { map_id: 1 }, multiCampaign: { arena_status: 4 }, combat: { npcDuel: r, entities: {} } },
        pushBefore() {},
    }
    const attempt = (now, uuid, camp) => {
        c.now = now
        return beginArenaPetTimeline(c, { uuid, camp }, { skill_id: 50025805, index: 0 })
    }
    assert(attempt(20, '1', 1))
    const current = () => c.state.combat.npcDuel
    assert.equal(current().summon_perform.pause_due_ms, 20250)
    current().arena_casts['1'] = { skill_id: 50025805 }
    current().in_fight['1'] = {}
    c.state.combat.entities['1'] = { hp: 1 }
    c.now = 20.25
    assert(advanceArenaSummonPresentation(c, null))
    c.now = 21.4
    assert(!advanceArenaSummonPresentation(c, null))
    assert.equal(current().clock_total_paused_ms, 1150)
    assert(!attempt(25.149, '2', 2))
    assert(!attempt(31.149, '3', 1))
    assert(!attempt(41.149, '1', 1))
    assert(attempt(41.15, '1', 1))
})

test('arena actor identity is available to the timeline relay before its first HP report', () => {
    const f = npcArenaFixture('pet-timeline-initial-identity', 501)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        const run = f.state().combat.npcDuel,
            enemy = Object.values(run.actors).find((actor) => actor.camp === 2)
        assert.equal(f.state().combat.entities[enemy.uuid].config_id, enemy.config_id)
        const packets = f.call('SkillTimelinePosInfo', {
            uuid: enemy.uuid,
            skill_id: 50005705,
            pos: { x: 0, y: 0, z: 0 },
            rotation: { y: 0 },
        })
        assert.equal(f.decode(packets, 'SCProtoSkillTimelinePosInfo').length, 1)
    } finally {
        f.close()
    }
})
