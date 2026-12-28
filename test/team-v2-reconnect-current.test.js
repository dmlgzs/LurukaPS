import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { connectObtGcmClient } from './helpers/obt-gcm-client.js'
import { compileSharedTeamTarget } from '../src/team-v2-run-target.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { currentBulletCatalogue } from '../src/current-bullet-catalogue.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { sharedConnectionHash } from '../src/team-v2-participants.js'
import { ErrorCode } from '../src/error-codes.js'

// One real loopback Gate3 pair,including reconnect after both go offline. Trusted post-main/menu
// qualification avoids replaying prerequisites;Unity reconstruction is not tested.
test(
    'shared reconnect commits new admission with login snapshots,keeps birth receipts and resumes the same damaged encounter',
    { timeout: 60000 },
    async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-shared-rejoin-')),
            clients = [],
            warnings = []
        let server,
            now = 1800000000
        try {
            server = await startServer(
                {
                    ...configuration(),
                    host: '127.0.0.1',
                    publicHost: '127.0.0.1',
                    gamePort: 0,
                    httpPort: 0,
                    database: ':memory:',
                    diagnosticsFile: path.join(directory, 'errors.jsonl'),
                    crcDelay: 0,
                    strongEncryption: true,
                    entryWorldChatNoticeDelayMs: 3600000,
                },
                {
                    info() {},
                    warn(line) {
                        warnings.push(line)
                    },
                },
            )
            const { game, store, protocol } = server,
                tables = game.tables,
                teams = game.teamV2,
                sessions = new Map(),
                original = game.dispatch.bind(game)
            let pending = []
            game.clock = () => now
            game.tick = () => []
            game.tickArena = () => []
            game.dispatch = (session, frame) => {
                if (session.id) sessions.set(session.id, session)
                const result = original(session, frame)
                if (session.id) sessions.set(session.id, session)
                const extra = pending
                pending = []
                return [...result, ...extra]
            }
            const connect = async (account) => {
                    const client = await connectObtGcmClient(server)
                    clients.push(client)
                    const logged = await client.login(account)
                    assert.equal(logged.entered.frame.error, 0)
                    client.id = logged.playerId
                    await client.barrier()
                    return client
                },
                call = async (client, name, value = {}) => {
                    const entry = protocol.byName.get('CSProto' + name)
                    if (!entry.rsp) {
                        const request = client.encode(name, value),
                            start = client.trace.length
                        await client.transmit(request)
                        await client.barrier()
                        assert(
                            !client.trace.slice(start).some((frame) => frame.id === request.id && frame.error),
                            name + ': ' + warnings.at(-1),
                        )
                        return
                    }
                    const result = await client.call(name, value)
                    assert.equal(result.frame.error, 0, name + ': ' + warnings.at(-1))
                    return result
                },
                state = (client) => store.load(client.id).state,
                a = await connect('shared-rejoin-a'),
                b = await connect('shared-rejoin-b')
            for (const client of [a, b]) {
                await call(client, 'PlayerCustomData', {
                    name: Buffer.from('冒险者' + client.id).toString('base64'),
                    wardrobe_info: { ...state(client).player.basic_info.wardrobe, sex: 2 },
                })
                store.transact(client.id, 0, (draft) => {
                    draft.tasks = []
                    draft.taskRecords = [106001, 106002, 106009, 106010, 106012, 106013].map((task_id) => ({
                        task_id,
                        count: 1,
                        time: now - 1,
                    }))
                    draft.player.basic_info.lv = 45
                    draft.entrust ??= { records: {}, starRewards: [], nextInstanceId: 1 }
                    Object.assign(draft.entrust.records, {
                        3: { entrust_star: 1 },
                        5: { entrust_star: 1 },
                        8: { entrust_star: 1 },
                    })
                    Object.assign(draft.world, tables.position(tables.find('world_borthpos', 10045)))
                })
                await call(client, 'WorldTimeSync', { world_time: 123 })
            }
            assert.equal(teams.backend, null)
            // Qualification delegates only;the production backend remains closed.
            teams.backend = {
                startPrepare: (c, r) => teams.preparation.startPrepare(c, r),
                prepare: (c, r, q) => teams.preparation.prepare(c, r, q),
            }
            await call(a, 'TeamV2CreateTeam', {
                player_id: a.id,
                typ: 101,
                target: { dungeon_system_id: 10101 },
                limit: { level: 0 },
            })
            const room = () => teams.roomFor(a.id),
                run = () => teams.runs.read(room().run_id)
            await call(a, 'TeamV2InviteJoinTeam', { team_id: room().id, player_id: b.id })
            await call(b, 'TeamV2ReplyInviteJoin', { team_id: room().id, player_id: b.id, is_accept: true })
            await call(a, 'TeamV2StartPrepare', { team_id: room().id })
            for (const client of [a, b]) await call(client, 'TeamV2Prepare', { team_id: room().id, cancel: false })
            now += 5
            pending = teams.preparation.maintenance(now)
            await a.barrier()
            const compiled = compileSharedTeamTarget(tables, room())
            for (const client of [a, b]) {
                await client.wait(protocol.byName.get('CSProtoMultiCampaignBaseInfoSync').id)
                await call(client, 'MultiCampaignPlayerLoadFinish')
            }
            await call(a, 'WorldObjInteract', {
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
            const entry = run(),
                oldSession = sessions.get(a.id),
                member = entry.members.find((row) => row.id === a.id),
                hero = currentMapFormation(state(a)).control,
                enemy = Object.keys(entry.encounter.entities)[0],
                hp = entry.encounter.entities[enemy].hp,
                stamp = BigInt(now) * 1000n + 20n,
                bullet = '9007199254740993',
                config = [...currentBulletCatalogue(tables).values()][0],
                skill = pairs(heroBattleConfig(tables, hero).skillList).get(4),
                instance = state(a).entrust.run.instance_id
            assert.equal(entry.encounter.control.player_id, a.id)
            await call(a, 'BattleInfoReduce', {
                base_time: String(stamp),
                uint64_dic: [hero.guid, enemy],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -7, dmg_inc_id: 1 } }],
            })
            await call(a, 'CreateBullet', {
                unit_id: hero.guid,
                op_time: String(stamp + 1n),
                bullet_info: [
                    {
                        bullet_id: bullet,
                        config_id: config.id,
                        skill_id: skill,
                        creator_id: hero.guid,
                        target_id: enemy,
                        pos_x: 120,
                        pos_y: 30,
                        pos_z: -400,
                        dir_y: 10000,
                        verify_info: { source_type: 1, source_id: '-7', op_time: String(stamp + 1n) },
                    },
                ],
            })
            const birth = structuredClone(run().encounter.bullets[bullet]),
                peerStart = b.trace.length
            await a.close()
            await b.until(() => run().encounter.control?.player_id === b.id)
            assert.equal(run().encounter.entities[enemy].hp, hp - 7)
            assert(!run().departures?.[a.id])
            assert(!run().encounter.proxy_reports[a.id])
            const disappear = protocol.byName.get('SCProtoObjDisappearNtf'),
                decode = (frame) => protocol.decode(protocol.byId.get(frame.id).rsp, frame.payload)
            assert(
                b.trace
                    .slice(peerStart)
                    .some(
                        (frame) => frame.id === disappear.id && decode(frame).agent_uid === entry.player_agents[a.id],
                    ),
            )
            await call(b, 'BattleInfoReduce', {
                base_time: String(stamp + 2n),
                uint64_dic: [hero.guid, enemy],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -3, dmg_inc_id: 2 } }],
            })

            const rejoin = await connectObtGcmClient(server)
            clients.push(rejoin)
            const before = structuredClone(run()),
                beforeProfile = structuredClone(state(a)),
                packet = game.packet
            let injected = false
            try {
                game.packet = function (name, ...args) {
                    if (name === 'CSProtoMultiCampaignBaseInfoSync') {
                        injected = true
                        throw Error('injected-shared-login-snapshot')
                    }
                    return packet.call(this, name, ...args)
                }
                const failed = await rejoin.login('shared-rejoin-a', { reconnect: true })
                assert.notEqual(failed.entered.frame.error, 0)
                assert(injected)
                assert.deepEqual(run(), before, 'Snapshot failure must roll back the connection history and encounter')
                assert.deepEqual(state(a), beforeProfile)
                assert.equal(teams.runs.pendingEntries.size, 0)
                assert.equal(sessions.get(a.id).entered, false)
                rejoin.enterValue = failed.enterValue
            } finally {
                game.packet = packet
            }
            const entered = await call(rejoin, 'EnterGame', rejoin.enterValue)
            assert.equal(entered.data.player_id, a.id)
            rejoin.id = a.id
            await rejoin.barrier()
            const resumed = run(),
                latest = resumed.members.find((row) => row.id === a.id)
            assert.equal(resumed.id, entry.id)
            assert.equal(resumed.generation, entry.generation)
            assert.equal(state(a).entrust.run.instance_id, instance)
            assert.equal(resumed.encounter.entities[enemy].hp, hp - 10)
            assert.equal(latest.admission_connection_hash, member.admission_connection_hash)
            assert.equal(latest.connection_hashes.length, 2)
            assert.notEqual(sharedConnectionHash(latest), member.admission_connection_hash)
            assert.deepEqual(resumed.encounter.bullets[bullet], birth, 'Creation provenance must remain immutable')
            assert.equal(resumed.encounter.control.player_id, b.id, 'Rejoining does not steal a live peer grant')
            const appearStart = b.trace.length
            await call(rejoin, 'EnterDungeonScene', { scene_id: resumed.map_id, creator_id: resumed.captain })
            await call(rejoin, 'MultiCampaignPlayerLoadFinish')
            await b.barrier()
            assert.equal(run().encounter.proxy_reports[a.id].connection_hash, sharedConnectionHash(latest))
            assert(
                b.trace
                    .slice(appearStart)
                    .some(
                        (frame) =>
                            frame.id === protocol.byName.get('SCProtoObjAppearNtf').id &&
                            decode(frame).agent_uid === entry.player_agents[a.id],
                    ),
            )
            const action = {
                    op_time: String(stamp + 3n),
                    action_info: [{ unit_id: hero.guid, bullet_id: bullet, action_type: 3 }],
                },
                actionEntry = protocol.byName.get('CSProtoBulletActionChange')
            assert.throws(
                () =>
                    original(oldSession, {
                        id: actionEntry.id,
                        seq: 900000,
                        payload: protocol.encode(actionEntry.req, action),
                    }),
                (error) => error.code === ErrorCode.TeamTargetChanged,
            )
            await call(rejoin, 'BulletActionChange', action)
            assert.equal(run().encounter.bullets[bullet].removed, true)
            assert.equal(teams.runs.pendingEntries.size, 0)
            // The other necessary lifecycle branch:no ready peer survives.
            // Login restores the same snapshot but grants no AI until9602.
            await b.close()
            await rejoin.until(() => run().encounter.control?.player_id === a.id)
            await rejoin.close()
            const alone = await connectObtGcmClient(server)
            clients.push(alone)
            const soloLogin = await alone.login('shared-rejoin-b', { reconnect: true })
            assert.equal(soloLogin.entered.frame.error, 0)
            alone.id = b.id
            assert.equal(run().encounter.control, null)
            assert.equal(run().encounter.pending_control, entry.encounter.control.object_id)
            assert.equal(run().encounter.entities[enemy].hp, hp - 10)
            await call(alone, 'EnterDungeonScene', { scene_id: run().map_id, creator_id: entry.captain })
            await call(alone, 'MultiCampaignPlayerLoadFinish')
            assert.equal(run().encounter.control.player_id, b.id)
            assert.equal(run().encounter.pending_control, undefined)
            assert.equal(run().encounter.entities[enemy].hp, hp - 10)
            assert(!warnings.some((line) => line.includes('presence omitted')), warnings.join('\n'))
            teams.backend = null
        } finally {
            for (const client of clients) await client.close()
            if (server) await server.close()
            assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'lurukaps-shared-rejoin-'))
            for (const name of fs.readdirSync(directory)) {
                assert.equal(name, 'errors.jsonl')
                fs.unlinkSync(path.join(directory, name))
            }
            fs.rmdirSync(directory)
        }
    },
)
