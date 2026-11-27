import test from 'node:test'
import assert from 'node:assert/strict'
import { targetFixture, protocol, tables } from './team-v2-target-change-fixture.js'
import { compileSharedTeamTarget } from '../src/team-v2-run-target.js'

test('atomic current entry keeps personal returns and publishes the full roster before PLAY and shared scene data', () => {
    const f = targetFixture({ count: 2 }),
        teams = f.game.teamV2,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        named = (packet) => protocol.byId.get(packet.id).name,
        p = teams.preparation,
        room = () => f.room(),
        begin = () => {
            f.call(0, 'TeamV2StartPrepare', { team_id: room().id })
            for (const who of [0, 1]) f.call(who, 'TeamV2Prepare', { team_id: room().id, cancel: false })
            f.advance(5)
        },
        seq = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
    try {
        assert.equal(teams.backend, null)
        const dungeon = tables.find('dungeon_material', 10101)
        // One ordinary private entry checks that deferring is opt-in. This is
        // the same target leaf,not a story or dungeon-type matrix.
        const normal = f.call(0, 'MultiCampaignCreate', { dungeon_id: dungeon.dungeonId, scene_type: 12 })
        assert(normal.some((packet) => named(packet) === 'CSProtoWorldMapSync'))
        assert.equal(
            decode(normal.find((packet) => named(packet) === 'CSProtoMultiCampaignBaseInfoSync')).player_list.length,
            1,
        )
        f.call(0, 'CampaignQuit')
        const returns = [0, 1].map((who) => {
            f.store.transact(f.id(who), 0, (state) => {
                state.world.pos = { ...state.world.pos, x: state.world.pos.x + who * 17 }
            })
            const w = f.state(who).world
            return { map_id: w.map_id, point_id: w.point_id, area_id: w.area_id, pos: { ...w.pos }, angle: w.angle }
        })
        f.create()
        // Qualification hooks only:production backend stays closed until
        // exit/failure/rejoin are composed. Entry itself is the real adapter.
        teams.backend = { startPrepare: (c, r) => p.startPrepare(c, r), prepare: (c, r, q) => p.prepare(c, r, q) }
        begin()
        const compiled = compileSharedTeamTarget(tables, room()),
            beforeStates = [0, 1].map((who) => structuredClone(f.state(who))),
            beforeSeq = seq(),
            original = teams.encodeNotice
        let encodedAfterBind = false
        try {
            teams.encodeNotice = (name, value, recipient) => {
                if (
                    name === 'CSProtoWorldMapSync' &&
                    value.map_id === compiled.route.scene.id &&
                    recipient === f.id(1)
                ) {
                    const run = teams.runs.read(teams.roomFor(f.id(0)).run_id)
                    encodedAfterBind = run?.phase === 'loading' && run.members.length === 2
                    throw Error('injected-shared-entry-encoding')
                }
                return original(name, value, recipient)
            }
            p.maintenance(f.now())
        } finally {
            teams.encodeNotice = original
        }
        assert(encodedAfterBind)
        assert.equal(room().state, 1)
        assert.equal(room().run_id, undefined)
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            beforeStates,
        )
        assert.deepEqual(seq(), beforeSeq)
        assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM team_v2_runs').get().n, 0)

        begin()
        const packets = p.maintenance(f.now()),
            run = teams.runs.read(room().run_id)
        assert.equal(run.phase, 'loading')
        assert.equal(p.get(room().id).status, 'handed_off')
        assert.deepEqual(run.encounter.proxy_reports, {})
        assert.equal(run.encounter.control, undefined, 'No NPC grant before the real proxy/marker barrier')
        const ids = [f.id(0), f.id(1)]
        for (const who of [0, 1]) {
            const own = packets.filter((packet) => packet.recipient === f.id(who)),
                base = own.filter((packet) => named(packet) === 'CSProtoMultiCampaignBaseInfoSync'),
                world = own.filter((packet) => named(packet) === 'CSProtoWorldMapSync')
            assert.equal(base.length, 1)
            assert.equal(world.length, 1, 'Scene transition must not be published once privately and again shared')
            assert.deepEqual(
                decode(base[0]).player_list.map((row) => row.pid),
                ids,
            )
            const play = own.find(
                    (packet) =>
                        named(packet) === 'CSProtoTeamV2TeamUpdateNotify' &&
                        decode(packet).reason === 0 &&
                        decode(packet).team.state === 4,
                ),
                loading = own.find(
                    (packet) => named(packet) === 'CSProtoTeamV2TeamUpdateNotify' && decode(packet).reason === 8,
                )
            assert(play && loading)
            assert(
                own.indexOf(base[0]) < own.indexOf(play) &&
                    own.indexOf(play) < own.indexOf(loading) &&
                    own.indexOf(loading) < own.indexOf(world[0]),
            )
            assert(decode(play).team.member_list.every((member) => member.play))
            const data = decode(world[0])
            assert.equal(data.creator_id, f.id(0))
            assert.equal(data.map_id, run.map_id)
            assert.deepEqual(
                data.map_info.players.map((player) => player.player_id),
                ids,
            )
            const attrs = own
                .slice(0, own.indexOf(world[0]))
                .find((packet) => named(packet) === 'CSProtoHeroAttrInfoSync')
            assert.equal(decode(attrs).heros.length, 2)
            const after = own
                .slice(own.indexOf(world[0]) + 1)
                .filter((packet) => named(packet) === 'CSProtoObjBattleInfoSync')
            for (const entity of Object.values(run.encounter.entities))
                assert(
                    after.some((packet) =>
                        decode(packet).infos.some((info) => info.uuid === entity.uuid && info.hp === entity.hp),
                    ),
                )
            const state = f.state(who)
            assert.equal(state.sharedTeamRun.id, run.id)
            assert.equal(state.world.map_id, run.map_id)
            assert.deepEqual(state.entrust.run.return_world, returns[who])
            assert.equal(state.entrust.run.favor_entry.members.length > 0, true)
        }
        assert.deepEqual(p.maintenance(f.now()), [], 'The entry receipt must not publish a second scene')
    } finally {
        teams.backend = null
        f.close()
    }
})
