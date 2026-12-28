import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('solo current arena entry and exit reset TeamV2 lobby/match separately from9567 and preserve real rooms', () => {
    const f = npc501Fixture('duel-lobby-reset-current')
    try {
        f.prepare()
        const check = (packets) => {
            const team = f.decode(packets, 'CSProtoTeamV2TeamUpdateNotify')[0],
                match = f.decode(packets, 'CSProtoTeamV2MatchNotify')[0]
            assert.equal(team.reason, 2)
            assert.equal(team.team.team_id, '0')
            assert.equal(team.team.typ, 1)
            assert.deepEqual(team.team.member_list, [])
            assert.equal(match.match.state, 0)
            assert.equal(match.reason, 1)
            assert.equal(match.succeed, false)
            assert.equal(
                f.decode(packets, 'CSProtoTeamV2InviteSync').length,
                0,
                'reason0 empty invite would not clear current client state',
            )
        }
        check(f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId }))
        const quit = f.call('MultiCampaignQuit')
        check(quit)
        const legacy = f.decode(quit, 'CSProtoMultiCampaignBaseInfoSync').at(-1)
        assert.deepEqual(legacy.player_list, [])
        assert.equal(f.state().multiCampaign, undefined)
        check(f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId }))
        const roomFor = f.game.teamV2.roomFor,
            notices = []
        try {
            f.game.teamV2.roomFor = () => ({ id: 123 })
            assert.equal(f.game.resetSoloArenaLobby({ id: f.session.id, pushBefore: (...a) => notices.push(a) }), false)
            assert.deepEqual(notices, [])
        } finally {
            f.game.teamV2.roomFor = roomFor
        }
    } finally {
        f.close()
    }
})
