import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('current NPC duel exit clears the actual9567 team-count cache and admits a different duel without clearing real teams', () => {
    const f = npc501Fixture('npc-duel-team-cache-current'),
        members = new Map()
    // Current TeamMatchBattleData060015c7 clears the map, then adds each
    // player_list member; MultiTeamManager0601c2db tests this same count.
    const accept = (packets) => {
        for (const packet of packets) {
            if (packet.id !== 9567 || packet.error) continue
            const data = f.protocol.decode(f.protocol.byId.get(9567).rsp, packet.payload)
            members.clear()
            for (const row of data.player_list ?? []) members.set(String(row.pid), row)
        }
        return packets
    }
    try {
        f.prepare()
        const created = accept(f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })),
            dirty = created.find((packet) => packet.id === 9567)
        assert.equal(members.size, 1)
        accept(f.ready())
        const run = f.state().combat.npcDuel
        assert(run.end_at > f.nowMs / 1000)
        // Complete through the real configured timer. Outcome1/2/3 is left to
        // the existing score/timer producer; no result or HP is injected.
        f.advance(Math.ceil(run.end_at * 1000 - f.nowMs) + 1)
        accept(f.tick())
        assert(f.state().combat.npcDuel.result, 'a real settlement must precede the tested exit')
        const before = f.state(),
            sql = f.sql(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(9567).rsp && value.player_list?.length === 0)
                throw Error('duel-member-clear-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('MultiCampaignQuit'), /duel-member-clear-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), sql)
        const exited = accept(f.call('MultiCampaignQuit')),
            clear = exited.find((packet) => packet.id === 9567)
        assert.equal(members.size, 0, 'current client IsInMultiTeam must become false before the next start click')
        assert(clear && clear.payload.length > 0, 'explicit zero scalar fields instantiate the clear snapshot')
        const data = f.protocol.decode(f.protocol.byId.get(9567).rsp, clear.payload)
        assert.equal(data.dungeon_id, 0)
        assert.equal(data.dungeon_scene_id, 0)
        assert(exited.indexOf(clear) < exited.findIndex((packet) => packet.id === 9511))
        assert.equal(f.state().multiCampaign, undefined)
        // Returning to the world may create its combat runtime; the arena
        // runtime itself must be gone.
        assert.equal(f.state().combat?.npcDuel, undefined)

        // Simulate the already reported stale client cache only; the server
        // remains outside the duel. A normal new login repairs that cache.
        accept([dirty])
        assert.equal(members.size, 1)
        accept(f.coldLogin())
        assert.equal(members.size, 0)
        const next = f.tables.find('kibo_duel', 502)
        assert.notEqual(next.dungeonId, f.duel.dungeonId)
        f.call('KiboDuelGetGroup', { u32: next.id })
        const formation = structuredClone(f.state().kiboDuelGroups[0])
        assert(formation.pet_guids.every((pet) => pet.id !== '0'))
        f.call('KiboDuelGroupChange', { type: 6, group: formation })
        assert.equal(members.size, 0, 'the shared start-button guard permits another opponent')
        accept(f.call('MultiCampaignCreate', { dungeon_id: next.dungeonId }))
        assert.equal(f.state().multiCampaign.duel_id, next.id)
        assert.equal(members.size, 1)
        accept(f.call('MultiCampaignQuit'))
        assert.equal(members.size, 0)

        // Only the guard is isolated here; no deferred multiplayer flow is run.
        for (const service of [f.game.legacyMatchTeams, f.game.teamV2]) {
            const original = service.roomFor
            let pushed = false
            service.roomFor = () => ({ id: 1 })
            try {
                assert.equal(
                    f.game.clearSoloCampaignMembers({
                        id: f.session.id,
                        pushBefore() {
                            pushed = true
                        },
                    }),
                    false,
                )
            } finally {
                service.roomFor = original
            }
            assert.equal(pushed, false, 'an authoritative persisted team must keep its roster')
        }
    } finally {
        f.close()
    }
})
