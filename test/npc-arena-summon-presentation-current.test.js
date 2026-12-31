import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { arenaSummonPresentationChoice } from '../src/npc-arena-summon-presentation.js'
import { ErrorCode } from '../src/error-codes.js'

function ready(f) {
    f.prepare()
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.call('MultiCampaignPlayerLoaded')
    f.call('MultiCampaignPlayerLoadFinish')
    const first = Object.values(f.state().combat.npcDuel.actors).find((a) => a.camp === 1)
    f.call('KiboDuelArenaSetFirstReq', { pet_guid: first.source_guid })
    f.call('KiboDuelArenaFirstConfirmReq')
    f.advance(Math.ceil(f.state().combat.npcDuel.intro_until * 1000) - f.nowMs)
    const packets = f.tick()
    assert.equal(f.decode(packets, 'SCProtoSummonTimelinePlaySync')[0].play, false)
    f.advance(50000)
    f.tick()
}
const summon = (f, actor, replacement = '0') =>
    f.call('KiboDuelArenaSummonReq', {
        pet_guid: actor.uuid,
        source_pet_guid: actor.source_guid,
        pos: f.state().combat.npcDuel.positions.selfSummon.pos,
        angle: 0,
        replace_kibo_guid: replacement,
    })
function endMovie(f) {
    const end = f.state().combat.npcDuel.summon_perform.end_ms
    f.advance(end - f.nowMs)
    return f.tick()
}

test('11810 emits S1/KEY movies, reserves the card once, accepts visual echoes and atomically deploys before11877 release', () => {
    const f = npcArenaFixture('summon-movies-current', 1003)
    try {
        ready(f)
        const run = f.state().combat.npcDuel
        const key = Object.values(run.actors).find(
            (a) => a.camp === 1 && a.source_guid === run.key_selection.source_guid,
        )
        assert(key && !run.ever_summoned[key.uuid])
        const normal = Object.values(run.actors).find(
            (a) => a.camp === 1 && a.uuid !== key.uuid && !run.in_fight[a.uuid],
        )
        const before = structuredClone(f.state()),
            original = f.game.packet
        f.game.packet = function (name, ...args) {
            if (name === 'SCProtoSummonTimelinePlaySync') throw Error('movie start fault')
            return original.call(this, name, ...args)
        }
        assert.throws(() => summon(f, normal), /movie start fault/)
        f.game.packet = original
        assert.deepEqual(f.state(), before)
        const packets = summon(f, normal)
        assert.equal(f.decode(packets, 'SCProtoSummonTimelinePlaySync')[0].is_key_summon, false)
        assert(!f.state().combat.npcDuel.in_fight[normal.uuid])
        assert(!f.decode(packets, 'SCProtoKiboDuelArenaCardInfoSync')[0].pet_guids.includes(normal.source_guid))
        const points = f.state().combat.npcDuel.energy[1].points
        assert.equal(f.decode(summon(f, normal), 'SCProtoSummonTimelinePlaySync').length, 0)
        assert.equal(f.state().combat.npcDuel.energy[1].points, points)
        const pending = f.state().combat.npcDuel.summon_perform
        f.call('SkillStart', {
            unit_id: run.trainer_guid,
            skill: { skill_id: pending.skill_id, index: pending.skill_index },
            op_time: String(f.nowMs),
            verify_info: { battle_index: '9007199254740993', source_type: 0 },
        })
        f.call('SkillStop', { unit_id: run.trainer_guid, skill_id: String(pending.skill_id), op_time: String(f.nowMs) })
        f.advance(pending.pause_due_ms - f.nowMs)
        const pausePackets = f.tick()
        assert.equal(f.decode(pausePackets, 'SCProtoKiboDuelSkillPauseSync')[0].pause, true)
        const pausedClock = f.clocks(pausePackets).at(-1)
        const priorEnd = f.state().combat.npcDuel.end_at
        const beforeEnd = structuredClone(f.state())
        f.game.packet = function (name, ...args) {
            if (name === 'SCProtoKiboInFightChange') throw Error('movie deploy fault')
            return original.call(this, name, ...args)
        }
        assert.throws(() => endMovie(f), /movie deploy fault/)
        f.game.packet = original
        assert.deepEqual(f.state(), beforeEnd)
        const ended = f.tick(),
            playId = f.protocol.byName.get('SCProtoKiboInFightChange').id,
            pauseId = f.protocol.byName.get('SCProtoKiboDuelSkillPauseSync').id
        assert(ended.findIndex((p) => p.id === playId) < ended.findIndex((p) => p.id === pauseId))
        assert(ended.findIndex((p) => p.id === 9205) < ended.findIndex((p) => p.id === playId))
        assert.equal(f.clocks(ended).at(-1).now_ms, pausedClock.now_ms)
        assert.equal(
            f.decode(ended, 'SCProtoKiboDuelArenaInfoSync').length,
            0,
            'movie release does not replay the battle stage',
        )
        assert(f.state().combat.npcDuel.in_fight[normal.uuid])
        assert(f.state().combat.npcDuel.end_at > priorEnd)
        assert(f.state().combat.npcDuel.energy[1].points > points)
        assert.equal(f.state().combat.npcDuel.summon_presentation.normal_count, 1)
        const keyPackets = summon(f, key)
        assert.equal(f.decode(keyPackets, 'SCProtoSummonTimelinePlaySync')[0].is_key_summon, true)
        assert.equal(f.decode(keyPackets, 'SCProtoKiboDuelSkillPauseSync')[0].pause, true)
        assert.throws(
            () => f.call('GamePause', { operate: true, game_time: String(f.nowMs) }),
            (e) => e.code === ErrorCode.PlayerPauseErr,
        )
        endMovie(f)
        assert.equal(f.state().combat.npcDuel.summon_presentation.normal_count, 1)
        const beforeSwap = f.state().combat.npcDuel
        const hand = Object.values(beforeSwap.actors).filter((a) => a.camp === 1 && !beforeSwap.in_fight[a.uuid])
        const third = hand.at(-1)
        const first = Object.keys(run.in_fight).find((id) => run.actors[id].camp === 1)
        const expected = hand.map((a) => (a === third ? run.actors[first].source_guid : a.source_guid))
        const cards = (frames) => f.decode(frames, 'SCProtoKiboDuelArenaCardInfoSync').map((p) => p.pet_guids)
        const reserve = summon(f, third, first)
        assert.equal(f.decode(reserve, 'SCProtoSummonTimelinePlaySync')[0].play, true)
        assert.deepEqual(cards(reserve), [expected])
        assert.ok(f.state().combat.npcDuel.in_fight[first])
        const release = endMovie(f)
        assert.ok(f.state().combat.npcDuel.in_fight[third.uuid])
        assert.equal(f.state().combat.npcDuel.in_fight[first], undefined)
        assert.deepEqual(cards(release), [], '11811 commits the reserved hand without another card refresh')
        assert.equal(f.state().combat.npcDuel.summon_presentation.normal_count, 2)
        f.call('GamePause', { operate: true, game_time: String(f.nowMs) })
        f.advance(250)
        assert.deepEqual(cards(f.call('GamePause', { operate: false, game_time: String(f.nowMs) })), [expected])
        f.call('KiboDuelSurrender')
        // Only a settled match is restored by a cold login. An unfinished
        // duel intentionally returns to the NPC preparation scene.
        assert.deepEqual(cards(f.coldLogin()), [expected])
        f.call('MultiCampaignPlayerLoaded')
        assert.deepEqual(cards(f.call('MultiCampaignPlayerLoadFinish')), [])
    } finally {
        f.close()
    }
})

test('guide world pause and movie pause release independently without duplicate duration or stranded deployment', () => {
    const f = npcArenaFixture('summon-overlap-current', 1003)
    try {
        ready(f)
        const run = f.state().combat.npcDuel,
            baseline = run.end_at,
            key = Object.values(run.actors).find((a) => a.camp === 1 && a.source_guid === run.key_selection.source_guid)
        f.call('GamePause', { operate: true, game_time: String(f.nowMs) })
        f.tick()
        assert.equal(f.session.npcArenaTick, false)
        const begin = f.nowMs
        f.advance(50)
        const beginPackets = summon(f, key)
        // server.js tracks returned packets after dispatch; the in-memory
        // fixture invokes that transport boundary explicitly here.
        f.game.trackArenaTick(f.session, 11810, beginPackets)
        assert.equal(f.session.npcArenaTick, true, '11876 wakes a movie even after guide pause disabled idle ticks')
        assert(f.state().combat.npcDuel.pause && f.state().combat.npcDuel.summon_perform.paused)
        f.advance(450)
        const release = f.call('GamePause', { operate: false, game_time: String(f.nowMs) })
        assert.equal(f.clocks(release).at(-1).paused, true)
        assert.equal(f.state().combat.npcDuel.pause, undefined)
        const ended = endMovie(f),
            expected = (f.nowMs - begin) / 1000
        assert.equal(f.state().combat.npcDuel.end_at, baseline + expected)
        assert.equal(f.clocks(ended).at(-1).paused, false)
        assert(f.state().combat.npcDuel.in_fight[key.uuid])
        assert.equal(f.state().combat.npcDuel.summon_perform, undefined)
        assert.equal(f.state().combat.npcDuel.clock_pause_checkpoint_ms, undefined)
        const ordinary = Object.values(f.state().combat.npcDuel.actors).find(
            (actor) => actor.camp === 1 && !f.state().combat.npcDuel.in_fight[actor.uuid],
        )
        summon(f, ordinary)
        const pending = f.state().combat.npcDuel.summon_perform
        f.advance(pending.pause_due_ms - f.nowMs)
        f.tick()
        f.advance(500)
        const quit = f.call('KiboDuelSurrender')
        assert.equal(f.decode(quit, 'SCProtoKiboDuelSkillPauseSync').at(-1).pause, false)
        assert.equal(f.state().combat.npcDuel.summon_perform, undefined)
        assert(!f.state().combat.npcDuel.in_fight[ordinary.uuid])
        assert.equal(f.state().multiCampaign.arena_status, 7)
        f.call('SkillStop', { unit_id: run.trainer_guid, skill_id: String(pending.skill_id), op_time: String(f.nowMs) })
    } finally {
        f.close()
    }
})

test('S1 exhausted ordinary quota waits for combat cooldown, while a first KEY can bypass it once', () => {
    const game = [
        { title: 'KIBO_DUEL_SUMMON_NORM_TIMELINE_COUNT', value: '2' },
        { title: 'KIBO_DUEL_SUMMON_NORM_TIMELINE_COOLDOWN', value: '30000' },
        { title: 'KIBO_DUEL_SUMMON_NORM_TIMELINE_SKILL', value: '19999908' },
        { title: 'KIBO_DUEL_SUMMON_KEY_TIMELINE_SKILL', value: '19999909' },
        { title: 'KIBO_DUEL_SUMMON_NORM_TIMELINE_SWITCH', value: 'True' },
    ]
    const run = {
        summon_presentation: { normal_count: 2, normal_ready_at_ms: 130000 },
        key_selection: { source_guid: 'key' },
        ever_summoned: {},
    }
    const c = { now: 129.999, tables: { get: () => game }, state: { combat: { npcDuel: run } } }
    assert.equal(arenaSummonPresentationChoice(c, { uuid: 'ordinary', source_guid: 'ordinary' }), null)
    assert.equal(arenaSummonPresentationChoice(c, { uuid: 'key', source_guid: 'key' }).key, true)
    run.ever_summoned.key = true
    assert.equal(arenaSummonPresentationChoice(c, { uuid: 'key', source_guid: 'key' }), null)
    c.now = 130
    assert.equal(arenaSummonPresentationChoice(c, { uuid: 'ordinary', source_guid: 'ordinary' }).key, false)
})
