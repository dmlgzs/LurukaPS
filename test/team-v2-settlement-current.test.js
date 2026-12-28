import test from 'node:test'
import assert from 'node:assert/strict'
import { targetFixture, protocol, tables } from './team-v2-target-change-fixture.js'
import { compileSharedTeamTarget } from '../src/team-v2-run-target.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { ErrorCode } from '../src/error-codes.js'

// One current pair/target. Two successful rounds are needed for the mutually
// exclusive same-scene repeat and stay/exit paths;no dungeon/actor matrix.
test('current settlement choices replay after full caches,protect peer chests and exit through the actual9511 before a fresh team round', () => {
    const f = targetFixture({ count: 2 }),
        teams = f.game.teamV2,
        run = () => teams.runs.read(f.room().run_id),
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        named = (packet) => protocol.byId.get(packet.id).name,
        context = (who) => ({
            id: f.id(who),
            state: f.state(who),
            now: f.now(),
            combatSessionId: f.sessions[who].token,
        }),
        startPrepared = () => {
            f.call(0, 'TeamV2StartPrepare', { team_id: f.room().id })
            for (const who of [0, 1]) f.call(who, 'TeamV2Prepare', { team_id: f.room().id, cancel: false })
            f.advance(5)
            teams.preparation.maintenance(f.now())
        },
        loadStart = () => {
            for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
            const compiled = compileSharedTeamTarget(tables, f.room())
            f.call(0, 'WorldObjInteract', {
                objs: [
                    {
                        obj: {
                            obj_id: compiled.stages[0].row.id,
                            complete: true,
                            state_data: { complete: true, step: 1 },
                        },
                    },
                ],
            })
        }
    let hit = 1
    const win = () => {
        while (run().encounter.control) {
            assert(hit < 100, 'Only this configured two-wave encounter may run')
            const current = run(),
                group = current.encounter.control.object_id,
                ids = Object.keys(current.encounter.entities).filter(
                    (id) => Number(BigInt(id) & 0xffffffffn) === group,
                ),
                hero = currentMapFormation(f.state(0)).control
            assert(ids.length > 0)
            f.call(0, 'BattleInfoReduce', {
                base_time: String(f.now() * 1000 + 20),
                uint64_dic: [hero.guid, ...ids],
                battle_info: ids.map((id, index) => ({
                    hurt_info: { from_id: '1', tar_id: String(index + 2), hp_change: -0x7fffffff, dmg_inc_id: hit++ },
                })),
            })
        }
        assert.equal(run().phase, 'complete')
    }
    try {
        // Current non-team UI can send stay=false before9511 too.
        f.call(0, 'MultiCampaignCreate', {
            dungeon_id: tables.find('dungeon_material', 10101).dungeonId,
            scene_type: 12,
        })
        f.call(0, 'EndDungeonScene', { result: 4 })
        f.store.transact(f.id(0), 0, (state) => {
            state.player.heros_info.battle_infos[0].final_blow_guid = '0'
        })
        const privateOption = f.call(0, 'MultiCampaignSetTeamOptionReq', { stay: false })
        assert(!privateOption.some((packet) => packet.id === 9569), '9569 has no typed acknowledgement')
        assert(privateOption.some((packet) => packet.id === 9576 && decode(packet).stay === false))
        f.call(0, 'MultiCampaignQuit')
        assert(
            !Object.hasOwn(f.state(0).player.heros_info.battle_infos[0], 'final_blow_guid'),
            'Normal battle refresh repairs the old invalid GroupHero field',
        )
        assert.equal(
            f.call(0, 'MultiCampaignSetTeamOptionReq', { stay: false }).filter((packet) => packet.id === 9576).length,
            0,
        )
        f.create()
        assert.equal(teams.backend, null)
        teams.backend = {
            startPrepare: (c, r) => teams.preparation.startPrepare(c, r),
            prepare: (c, r, q) => teams.preparation.prepare(c, r, q),
        }
        startPrepared()
        const firstId = run().id,
            firstReturn = [0, 1].map((who) => structuredClone(f.state(who).entrust.run.return_world)),
            chest = compileSharedTeamTarget(tables, f.room()).route.chest.id
        assert.deepEqual(
            teams.runs.baseInfo(context(0)).team_option_list,
            [],
            'Admission is not an invented stay choice',
        )
        assert.throws(
            () => f.call(1, 'MultiCampaignSetTeamOptionReq', { stay: true }),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        loadStart()
        win()
        f.call(0, 'StaminaBoxGet', { box_id: chest, times: 1 })
        assert.throws(
            () => f.call(0, 'MultiCampaignRestart'),
            (error) => error.code === ErrorCode.TeamWaitStateSync && /unresolved stamina chest/.test(error.message),
        )
        f.call(1, 'StaminaBoxGiveUp', { box_id: chest })
        const settled = [0, 1].map((who) => structuredClone(f.state(who).player)),
            again = f.call(0, 'MultiCampaignRestart'),
            secondId = run().id
        assert.notEqual(secondId, firstId)
        assert.equal(teams.runs.read(firstId).restart_entries[f.id(0)].chest_claimed, true)
        assert(teams.runs.read(firstId).restart_entries[f.id(1)].chest_given_up)
        for (const who of [0, 1]) {
            assert(
                again.some(
                    (packet) =>
                        named(packet) === 'CSProtoWorldMapSync' &&
                        decode(packet).cmd === 49 &&
                        (packet.recipient ?? f.id(0)) === f.id(who),
                ),
            )
            assert.deepEqual(
                f.state(who).player.sbag_infos,
                settled[who].sbag_infos,
                'Repeat does not reclaim/recharge the finished chest',
            )
        }
        f.advance(1)
        loadStart()
        win()
        f.call(0, 'StaminaBoxGet', { box_id: chest, times: 1 })
        f.call(1, 'StaminaBoxGiveUp', { box_id: chest })
        const before = structuredClone(run()),
            profiles = [0, 1].map((who) => structuredClone(f.state(who))),
            packet = f.game.packet
        let changed = false
        try {
            f.game.packet = function (name, value, ...args) {
                if (name === 'CSProtoMultiCampaignSetTeamOptionSync' && args[0]?.recipient === f.id(0)) {
                    changed = run().settlement_options?.[f.id(1)]?.stay === true
                    throw Error('injected-settlement-choice-recipient')
                }
                return packet.call(this, name, value, ...args)
            }
            assert.throws(
                () => f.call(1, 'MultiCampaignSetTeamOptionReq', { stay: true }),
                /injected-settlement-choice-recipient/,
            )
        } finally {
            f.game.packet = packet
        }
        assert(changed)
        assert.deepEqual(run(), before)
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            profiles,
        )
        const selected = f.call(1, 'MultiCampaignSetTeamOptionReq', { stay: true })
        assert.equal(selected.filter((row) => row.id === 9576).length, 2)
        assert(!selected.some((row) => row.id === 9569))
        assert.equal(f.room().members.length, 2, 'Choice alone must not remove a member or exit a scene')
        assert(f.state(1).sharedTeamRun)
        const chosen = structuredClone(run())
        f.call(1, 'MultiCampaignSetTeamOptionReq', { stay: true })
        assert.deepEqual(run(), chosen, 'Repeated choice must not rewrite its timestamp or revision')
        const replay = f.call(0, 'EnterDungeonScene', { scene_id: run().map_id, creator_id: run().captain }),
            base = replay.findIndex((row) => named(row) === 'CSProtoMultiCampaignBaseInfoSync'),
            choice = replay.findIndex((row) => row.id === 9576 && decode(row).player_id === f.id(1))
        assert(base >= 0 && choice > base, 'Replay must follow9510 CacheTeam rebuilding')
        assert.equal(decode(replay[base]).team_option_list[0].stay, true)
        assert.throws(
            () => f.call(0, 'MultiCampaignRestart'),
            (error) =>
                error.code === ErrorCode.TeamWaitStateSync && /exit has already been selected/.test(error.message),
        )
        const peerBefore = structuredClone(f.state(0)),
            left = f.call(1, 'MultiCampaignQuit')
        assert(!f.state(1).sharedTeamRun)
        assert(!f.state(1).entrust.run)
        assert.deepEqual(f.state(1).world.pos, firstReturn[1].pos)
        assert.equal(f.room().state, 4)
        assert.equal(f.room().members.length, 2)
        assert.equal(run().departures[f.id(1)].reason, 'quit')
        assert.deepEqual(f.state(0).player, peerBefore.player)
        assert(left.some((row) => named(row) === 'CSProtoWorldMapSync' && (row.recipient ?? f.id(1)) === f.id(1)))
        const outside = structuredClone(f.state(1)),
            closedChoice = f.call(1, 'MultiCampaignSetTeamOptionReq', { stay: true })
        assert.equal(
            closedChoice.filter((row) => row.id === 9576).length,
            0,
            'A late unscoped choice must not paint another team cache',
        )
        f.call(1, 'MultiCampaignQuit')
        assert.deepEqual(f.state(1), outside, 'Repeated9511 must not teleport again or use private exit')
        f.call(0, 'MultiCampaignSetTeamOptionReq', { stay: true })
        f.call(0, 'MultiCampaignQuit')
        assert.equal(teams.runs.read(secondId).phase, 'closed')
        assert.equal(f.room().state, 1)
        assert.equal(f.room().members.length, 2)
        assert.deepEqual(f.state(0).world.pos, firstReturn[0].pos)
        startPrepared()
        assert.notEqual(run().id, secondId)
        assert.equal(run().settlement_options, undefined, 'Old choices cannot carry into the next lobby admission')
        // The distinct quit-team button sends false,then the existing actual
        // TeamV2 exit operation,then9511;the last request is an idempotent exit.
        f.call(1, 'MultiCampaignSetTeamOptionReq', { stay: false })
        assert.equal(f.room().members.length, 2)
        f.call(1, 'TeamV2LeaveTeam', { team_id: f.room().id })
        assert.equal(f.room().members.length, 1)
        const departed = structuredClone(f.state(1))
        f.call(1, 'MultiCampaignQuit')
        assert.deepEqual(f.state(1), departed)
        f.call(0, 'CampaignQuit')
        teams.backend = null
    } finally {
        teams.backend = null
        f.close()
    }
})
