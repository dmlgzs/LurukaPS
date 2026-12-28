import test from 'node:test'
import assert from 'node:assert/strict'
import { targetFixture, protocol, tables } from './team-v2-target-change-fixture.js'
import { compileSharedTeamTarget } from '../src/team-v2-run-target.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroBattleLimits, heroModules, heroBattleConfig, pairs } from '../src/battle.js'
import { currentBulletCatalogue } from '../src/current-bullet-catalogue.js'
import { ErrorCode } from '../src/error-codes.js'

test('a failed shared retry atomically replaces both instances,archives the prior run and publishes same-scene full rosters', () => {
    const life = (f, who) => {
            const hero = currentMapFormation(f.state(who)).control
            return f.state(who).player.heros_info.battle_infos.find((row) => row.hero_id === hero.guid)
        },
        f = (() => {
            const f = targetFixture({ count: 2 })
            try {
                // Sibling private path qualification:an already failed saved hero must
                // be usable after11850 too. No full private dungeon/story replay.
                f.call(0, 'MultiCampaignCreate', {
                    dungeon_id: tables.find('dungeon_material', 10101).dungeonId,
                    scene_type: 12,
                })
                f.call(0, 'EndDungeonScene', { result: 4 })
                f.store.transact(f.id(0), 0, (state) => {
                    const hero = currentMapFormation(state).control,
                        row = state.player.heros_info.battle_infos.find((row) => row.hero_id === hero.guid)
                    Object.assign(row, { hp: 0, alive_state: 2, rescue_val: 1234 })
                })
                const serial = f.state(0).entrust.run.instance_id
                f.call(0, 'MultiCampaignRestart')
                assert(life(f, 0).hp > 0)
                assert.equal(life(f, 0).alive_state, 0)
                assert.equal(life(f, 0).rescue_val, 0)
                assert.equal(f.state(0).entrust.run.instance_id, serial + 1)
                f.call(0, 'MultiCampaignRestart')
                assert.equal(f.state(0).entrust.run.instance_id, serial + 1)
                f.call(0, 'CampaignQuit')
                f.create()
                const teams = f.game.teamV2,
                    p = teams.preparation
                assert.equal(teams.backend, null)
                teams.backend = {
                    startPrepare: (c, r) => p.startPrepare(c, r),
                    prepare: (c, r, q) => p.prepare(c, r, q),
                }
                f.call(0, 'TeamV2StartPrepare', { team_id: f.room().id })
                for (const who of [0, 1]) f.call(who, 'TeamV2Prepare', { team_id: f.room().id, cancel: false })
                f.advance(5)
                p.maintenance(f.now())
                teams.backend = null
                return { ...f, teams, runs: teams.runs, compiled: compileSharedTeamTarget(tables, f.room()) }
            } catch (error) {
                f.close()
                throw error
            }
        })(),
        hero = (who) => currentMapFormation(f.state(who)).control,
        run = () => f.runs.read(f.room().run_id),
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        named = (packet) => protocol.byId.get(packet.id).name,
        sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
        load = () => {
            for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        },
        start = () =>
            f.call(0, 'WorldObjInteract', {
                objs: [
                    {
                        obj: {
                            obj_id: f.compiled.stages[0].row.id,
                            complete: true,
                            state_data: { complete: true, step: 1 },
                        },
                    },
                ],
            })
    try {
        load()
        start()
        const oldId = run().id,
            enemy = Object.keys(run().encounter.entities)[0],
            stamp = String(f.now() * 1000 + 20),
            bullet = '9007199254740993'
        f.call(0, 'CreateBullet', {
            unit_id: hero(0).guid,
            op_time: stamp,
            bullet_info: [
                {
                    bullet_id: bullet,
                    config_id: currentBulletCatalogue(tables).values().next().value.id,
                    skill_id: pairs(heroBattleConfig(tables, hero(0)).skillList).get(4),
                    creator_id: hero(0).guid,
                    target_id: enemy,
                },
            ],
        })
        f.call(0, 'BattleInfoReduce', {
            base_time: stamp,
            uint64_dic: [enemy, hero(0).guid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -0x7fffffff, dmg_inc_id: 1 } }],
        })
        assert.equal(life(f, 0).alive_state, 2)
        f.advance(360)
        f.call(1, 'EndDungeonScene', { result: 4 })
        const old = structuredClone(run()),
            profiles = [0, 1].map((who) => structuredClone(f.state(who))),
            seq = sequences(),
            room = structuredClone(f.room())
        assert.throws(
            () => f.call(1, 'MultiCampaignRestart'),
            (error) => error.code === ErrorCode.IsNotMatchTeamLeader,
        )
        f.sessions[1].entered = false
        try {
            assert.throws(
                () => f.call(0, 'MultiCampaignRestart'),
                (error) => error.code === ErrorCode.PlayerNotOnline,
            )
        } finally {
            f.sessions[1].entered = true
        }
        let prepared = false
        const packet = f.game.packet
        try {
            f.game.packet = function (name, value, ...args) {
                if (name === 'CSProtoWorldMapSync' && value.cmd === 49 && args[0]?.recipient === f.id(1)) {
                    prepared = run().id !== oldId && run().phase === 'loading' && f.runs.read(oldId).phase === 'closed'
                    throw Error('injected-shared-retry-peer-scene')
                }
                return packet.call(this, name, value, ...args)
            }
            assert.throws(() => f.call(0, 'MultiCampaignRestart'), /injected-shared-retry-peer-scene/)
        } finally {
            f.game.packet = packet
        }
        assert(prepared)
        assert.deepEqual(run(), old)
        assert.deepEqual(f.room(), room)
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            profiles,
        )
        assert.deepEqual(sequences(), seq, 'A failed restart cannot consume run/player-agent/instance identities')
        const packets = f.call(0, 'MultiCampaignRestart'),
            fresh = run(),
            retired = f.runs.read(oldId)
        assert.notEqual(fresh.id, oldId)
        assert.equal(fresh.generation, old.generation + 1)
        assert.equal(fresh.restart_of, oldId)
        assert.equal(fresh.phase, 'loading')
        assert.equal(fresh.encounter.control, undefined)
        assert.deepEqual(fresh.encounter.proxy_reports, {})
        assert.equal(fresh.encounter.bullets, undefined)
        assert(Object.values(fresh.encounter.entities).every((row) => row.hp === row.max_hp && row.alive_state === 0))
        assert.equal(retired.phase, 'closed')
        assert.equal(retired.restart_to, fresh.id)
        assert.deepEqual(
            retired.encounter,
            old.encounter,
            'Historical damage,projectile and failure facts remain immutable',
        )
        for (const who of [0, 1]) {
            const state = f.state(who),
                before = profiles[who],
                own = packets.filter((row) => (row.recipient ?? f.id(0)) === f.id(who)),
                base = own.filter((row) => named(row) === 'CSProtoMultiCampaignBaseInfoSync'),
                world = own.filter((row) => named(row) === 'CSProtoWorldMapSync'),
                max = heroBattleLimits(heroModules(tables, state, hero(who))).hp
            assert.equal(base.length, 1)
            assert.equal(world.length, 1)
            assert.equal(decode(world[0]).cmd, 49)
            assert.deepEqual(
                decode(base[0]).player_list.map((row) => row.pid),
                [f.id(0), f.id(1)],
            )
            assert.deepEqual(
                decode(world[0]).map_info.players.map((row) => row.player_id),
                [f.id(0), f.id(1)],
            )
            assert(own.indexOf(base[0]) < own.indexOf(world[0]))
            assert.equal(state.entrust.run.instance_id, before.entrust.run.instance_id + 1)
            assert.equal(state.entrust.run.restart_of, before.entrust.run.instance_id)
            assert.deepEqual(state.entrust.run.return_world, before.entrust.run.return_world)
            assert.deepEqual(retired.restart_entries[f.id(who)], before.entrust.run)
            assert.equal(life(f, who).hp, max, 'Explicit local current-table retry ratio is10000')
            assert.equal(life(f, who).alive_state, 0)
            assert.equal(life(f, who).rescue_val, 0)
            assert.equal(
                life(f, who).sp,
                before.player.heros_info.battle_infos.find((row) => row.hero_id === hero(who).guid).sp,
            )
            assert.deepEqual(state.player.sbag_infos, before.player.sbag_infos, 'Retry is not a chest claim or cost')
            assert.deepEqual(state.pets, before.pets)
        }
        const snapshot = structuredClone(fresh),
            serials = [0, 1].map((who) => f.state(who).entrust.run.instance_id)
        assert.equal(f.call(0, 'MultiCampaignRestart').filter((row) => named(row) === 'CSProtoWorldMapSync').length, 0)
        assert.deepEqual(run(), snapshot)
        assert.deepEqual(
            [0, 1].map((who) => f.state(who).entrust.run.instance_id),
            serials,
        )
        f.call(0, 'BattleInfoReduce', {
            base_time: stamp,
            uint64_dic: [hero(0).guid, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 2 } }],
        })
        assert.deepEqual(
            run().encounter.entities,
            fresh.encounter.entities,
            'A pre-restart timed report cannot damage the new roster',
        )
        assert.equal(run().encounter.control, undefined)
        assert.throws(
            () => start(),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        load()
        start()
        assert.equal(run().phase, 'playing')
        assert.equal(run().encounter.control.player_id, f.id(0))
        assert.equal(
            f.store.db.prepare('SELECT due_at FROM team_v2_run_timers WHERE run_id=?').get(run().id).due_at,
            f.now() + 360,
        )
        assert.throws(
            () => f.call(0, 'MultiCampaignRestart'),
            (error) => error.code === ErrorCode.DungeonNotIn,
        )
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
