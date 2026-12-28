import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('current10786 admits selection and regular pauses, rejects presentation starts but accepts release', () => {
    const f = npc501Fixture('duel-pause-admission-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('MultiCampaignPlayerLoaded')
        f.call('MultiCampaignPlayerLoadFinish')
        const pause = (operate) => f.call('GamePause', { operate, game_time: String(f.nowMs) })
        pause(true)
        assert(f.state().combat.npcDuel.pause)
        f.advance(1)
        pause(false)
        const first = Object.values(f.state().combat.npcDuel.actors).find((a) => a.camp === 1)
        f.call('KiboDuelArenaSetFirstReq', { pet_guid: first.source_guid })
        f.call('KiboDuelArenaFirstConfirmReq')
        const before = structuredClone(f.state()),
            sql = f.sql()
        f.advance(1)
        assert.throws(
            () => pause(true),
            (e) => e.code === ErrorCode.PlayerPauseErr,
        )
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), sql)
        pause(false) // Official lines332/334 accept releases during the same presentation.
        f.advance(Math.ceil(f.state().combat.npcDuel.intro_until * 1000) - f.nowMs)
        f.tick()
        pause(true)
        const frozen = f.state().combat.npcDuel.pause.server_at
        f.advance(1250)
        pause(false)
        assert.equal(f.state().combat.npcDuel.pause, undefined)
        assert.equal(f.state().combat.npcDuel.end_at, frozen + 1.25 + Number(f.duel.time))
        f.call('KiboDuelSurrender')
        f.advance(1)
        assert.throws(
            () => pause(true),
            (e) => e.code === ErrorCode.PlayerPauseErr,
        )
        pause(false)
        assert.equal(f.state().combat.npcDuel.pause, undefined)
    } finally {
        f.close()
    }
})
