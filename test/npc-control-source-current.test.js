import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { recordArenaControlEvent, arenaControlState, advanceArenaControls } from '../src/npc-kibo-controls.js'

test('current control source admits a newly configured control and expires it on a clone of a real501 run', () => {
    const f = npc501Fixture('npc-control-source-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        const before = structuredClone(f.state()),
            state = structuredClone(before),
            run = state.combat.npcDuel,
            target = Object.values(run.actors).find((actor) => actor.camp === 1 && run.in_fight[actor.uuid]),
            uid = '9007199254740993'
        assert(target)
        const context = { state, now: f.nowMs / 1000, arena_now_ms: f.nowMs, pushBefore() {}, push() {} },
            effect = {
                op: 1,
                uniqueId: uid,
                tar_id: target.uuid,
                buff: {
                    cfg_id: 500026065,
                    layer: 1,
                    begin_time: String(f.nowMs),
                    total_time: '5000',
                    attacker_id: target.uuid,
                },
            }
        // This is an accepted-control component fact on a copy, not a claim
        // that the501 pet can cast the skill owning500026065 in Unity.
        state.combat.elements[uid] = effect
        recordArenaControlEvent(context, effect)
        assert.equal(
            arenaControlState(context, target.uuid).can_skill,
            false,
            'a current configured control must not be silently absent',
        )
        assert.equal(arenaControlState(context, target.uuid).can_move, false)
        assert.deepEqual(arenaControlState(context, target.uuid).blocked_slots, new Set([1, 2, 3, 4]))
        context.arena_now_ms += 5001
        context.now = context.arena_now_ms / 1000
        advanceArenaControls(context)
        assert.equal(arenaControlState(context, target.uuid).can_skill, true)
        assert.equal(arenaControlState(context, target.uuid).can_move, true)
        assert.equal(state.combat.elements[uid], undefined)
        assert.deepEqual(f.state(), before, 'component inspection must not alter the real privateGame run')
        const catalogue = JSON.parse(
                fs.readFileSync(new URL('../configs/npc-arena-controls.json', import.meta.url), 'utf8'),
            ),
            sources = JSON.parse(fs.readFileSync(path.join(f.tables.dir, '../decoded-sources.json'), 'utf8'))
        assert.equal(catalogue.origin, 'CURRENT_CLIENT_STATIC')
        for (const role of ['azurconfig', 'vstring'])
            assert.equal(catalogue[role + '_sha256'], sources.find((row) => row.role === role).decodedSha256)
        f.call('MultiCampaignQuit')
        assert.equal(f.state().multiCampaign, undefined)
    } finally {
        f.close()
    }
})
