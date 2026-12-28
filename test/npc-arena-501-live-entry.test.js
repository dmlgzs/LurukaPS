import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaPetAIProfile } from '../src/npc-kibo-pet-ai.js'

test('actual501 publishes campaign clock and two initial AI decisions without11875, with clock rollback, pause retries and cold reentry', () => {
    const f = npc501Fixture('npc501-live-entry-current')
    const clock = (packets) => {
        const c = f.clocks(packets).at(-1)
        assert(c, 'campaign9205 must be present')
        assert(BigInt(c.now_ms) > 1000000000000n, 'clock must be epoch milliseconds')
        assert(BigInt(c.sync_time_ms) > 1000000000000n)
        return c
    }
    const hp = () => Object.fromEntries(Object.entries(f.state().combat.entities).map(([id, e]) => [id, e.hp]))
    // Current PausableClockManager.Advance060289bb, without additional local
    // pause time: the protocol baseline must produce the actual300s deadline.
    const remaining = (value, nowMs, endAt) => {
        const current = Number(value.now_ms) + (value.paused ? 0 : Math.max(0, nowMs - Number(value.sync_time_ms)))
        return endAt - current / 1000
    }
    try {
        assert.equal(f.duel.dungeonId, 40007)
        for (const id of [500134, 500020]) assert(arenaPetAIProfile(f.tables, id)?.skills.length)
        f.prepare()
        f.borrowMovement()
        const borrowed = f.store.pending.get(f.session.id).state,
            oldBorrowed = structuredClone(borrowed),
            before = f.state(),
            oldSql = f.sql(),
            oldSequences = f.sequences(),
            encode = f.protocol.encode
        let injected = false
        f.protocol.encode = function (name, value) {
            if (name === f.protocol.byName.get('SCProtoPausableClockSync').rsp) {
                injected = true
                throw Error('npc501-first-clock-codec')
            }
            return encode.call(this, name, value)
        }
        try {
            assert.throws(() => f.call('MultiCampaignCreate', { dungeon_id: 40007 }), /npc501-first-clock-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert(injected, 'initial Create must attempt9205, not rely on later incidental traffic')
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), oldSql)
        assert.deepEqual(f.sequences(), oldSequences)
        assert.equal(f.store.pending.get(f.session.id).state, borrowed)
        assert.deepEqual(borrowed, oldBorrowed)
        const create = f.call('MultiCampaignCreate', { dungeon_id: 40007 })
        assert.equal(clock(create).paused, false)
        // Represent the former saved admission flag only. The real rebuild
        // must migrate it; no entry report, result, pose or damage is forged.
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.npcDuel = { ...s.combat.npcDuel, require_entry_report: true }
        })
        const start = f.ready()
        assert.equal(f.state().multiCampaign.arena_status, 4)
        assert.equal(f.state().combat.npcDuel.require_entry_report, false)
        assert.deepEqual(f.state().combat.npcDuel.entry_reports, {})
        const started = clock(start)
        assert.equal(started.paused, false)
        assert.equal(remaining(started, f.nowMs, f.state().combat.npcDuel.end_at), 300)
        const initialHp = hp(),
            initialScores = structuredClone(f.state().combat.npcDuel.scores)
        f.advance(1000)
        assert.equal(remaining(started, f.nowMs, f.state().combat.npcDuel.end_at), 299)
        const actions = [...start, ...f.tick()]
        const run = f.state().combat.npcDuel,
            first = [
                Object.values(run.actors).find((a) => a.camp === 1 && a.source_guid === f.state().kiboDuelFirstGuid),
                Object.values(run.actors).find((a) => a.camp === 2 && a.config_id === 500020 && run.in_fight[a.uuid]),
            ]
        assert(
            first.every((a) => a && run.in_fight[a.uuid]),
            'the two observed first pets remain deployed',
        )
        assert.deepEqual(
            first.sort((a, b) => a.camp - b.camp).map((a) => a.config_id),
            [500134, 500020],
        )
        const moved = [...f.decode(actions, 'SCProtoKiboStartMove'), ...f.decode(actions, 'SCProtoEntityStartMove')]
        assert.equal(f.decode(actions, 'SCProtoEntityStartMove')[0].uuid, first[0].uuid)
        assert.equal(f.decode(actions, 'SCProtoKiboStartMove')[0].move_action_type, 1)
        const skills = f.decode(actions, 'SCProtoSkillStartSync')
        for (const actor of first) {
            const moves = moved.filter((p) => p.uuid === actor.uuid),
                casts = skills.filter((p) => p.unit_id === actor.uuid)
            assert(
                moves.length + casts.length > 0,
                'both observed first pets must receive a legal AI action without11875',
            )
            for (const move of moves) {
                assert(run.in_fight[move.target_uuid])
                assert(move.precision > 0 && Number.isFinite(move.precision))
            }
            for (const cast of casts) {
                const profile = arenaPetAIProfile(f.tables, actor.config_id)
                assert(
                    [...profile.skills, profile.ultimate]
                        .filter(Boolean)
                        .some((s) => s.skill_id === cast.skill.skill_id && s.skill_slot === cast.skill.slot),
                )
            }
        }
        assert.deepEqual(hp(), initialHp, 'AI commands do not fabricate client hit damage')
        assert.deepEqual(f.state().combat.npcDuel.scores, initialScores)
        const paused = clock(f.call('GamePause', { operate: true, game_time: String(f.nowMs) }))
        assert.equal(paused.paused, true)
        const pauseAt = f.state().combat.npcDuel.pause.server_at,
            deadline = f.state().combat.npcDuel.end_at
        f.advance(2000)
        const repeated = clock(f.call('GamePause', { operate: true, game_time: String(f.nowMs) }))
        assert.equal(repeated.paused, true)
        assert.equal(repeated.now_ms, paused.now_ms)
        assert.equal(remaining(repeated, f.nowMs, deadline), remaining(paused, f.nowMs, deadline))
        assert.equal(f.state().combat.npcDuel.pause.server_at, pauseAt)
        assert.equal(f.state().combat.npcDuel.end_at, deadline)
        f.advance(1000)
        const resumedPackets = f.call('GamePause', { operate: false, game_time: String(f.nowMs) }),
            resumed = clock(resumedPackets),
            wireDeadline = Number(f.decode(resumedPackets, 'SCProtoKiboDuelArenaInfoSync').at(-1).status_endtime)
        assert.equal(resumed.paused, false)
        assert.equal(BigInt(resumed.total_paused_ms) - BigInt(paused.total_paused_ms), 3000n)
        assert.equal(remaining(resumed, f.nowMs, wireDeadline), 299)
        assert.equal(resumed.now_ms, paused.now_ms, 'resuming the world preserves the frozen logical instant')
        const afterResume = f.state().combat.npcDuel.end_at,
            total = f.state().combat.npcDuel.clock_total_paused_ms
        f.advance(100)
        const duplicateResume = clock(f.call('GamePause', { operate: false, game_time: String(f.nowMs) }))
        assert.equal(duplicateResume.paused, false)
        assert.equal(f.state().combat.npcDuel.end_at, afterResume)
        assert.equal(f.state().combat.npcDuel.clock_total_paused_ms, total)
        f.store.flushPending()
        f.coldLogin()
        assert(
            !f.state().combat?.npcDuel && !f.state().multiCampaign,
            'existing cold-login policy leaves the saved arena for a fresh real preparation',
        )
        f.call('KiboDuelGetGroup', { u32: 501 })
        const fresh = f.call('MultiCampaignCreate', { dungeon_id: 40007 })
        assert.equal(clock(fresh).paused, false)
        const rebuilt = f.ready()
        assert.equal(clock(rebuilt).paused, false)
        assert.equal(f.state().combat.npcDuel.require_entry_report, false)
        assert.deepEqual(f.state().combat.npcDuel.entry_reports, {})
        assert(!f.state().combat.npcDuel.result, 'no terminal outcome was manufactured')
    } finally {
        f.close()
    }
})
