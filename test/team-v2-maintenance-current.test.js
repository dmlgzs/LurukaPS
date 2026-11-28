import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { connectObtGcmClient } from './helpers/obt-gcm-client.js'
import { compileSharedTeamTarget } from '../src/team-v2-run-target.js'
import { currentTimeoutDeadline } from '../src/current-dungeon-failure.js'

test(
    'real maintenance timer hands off prepared peers and fails the same idle shared encounter with an offline captain',
    { timeout: 60000 },
    async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-team-worker-')),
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
                teams = game.teamV2,
                tables = game.tables
            game.clock = () => now
            game.tick = () => []
            game.tickArena = () => []
            const connect = async (account) => {
                    const client = await connectObtGcmClient(server)
                    clients.push(client)
                    const result = await client.login(account)
                    assert.equal(result.entered.frame.error, 0)
                    client.id = result.playerId
                    await client.barrier()
                    return client
                },
                call = async (client, name, value = {}) => {
                    const entry = protocol.byName.get('CSProto' + name),
                        start = client.trace.length
                    if (entry.rsp) {
                        const result = await client.call(name, value)
                        assert.equal(result.frame.error, 0, name + ': ' + warnings.at(-1))
                        return result
                    }
                    const request = client.encode(name, value)
                    await client.transmit(request)
                    await client.barrier()
                    assert(
                        !client.trace.slice(start).some((frame) => frame.id === entry.id && frame.error),
                        name + ': ' + warnings.at(-1),
                    )
                },
                state = (client) => store.load(client.id).state,
                a = await connect('worker-a')
            let b = await connect('worker-b')
            for (const client of [a, b]) {
                await call(client, 'PlayerCustomData', {
                    name: Buffer.from('维护验收' + client.id).toString('base64'),
                    wardrobe_info: { ...state(client).player.basic_info.wardrobe, sex: 2 },
                })
                // Trusted post-main/menu qualification only;no story replay or room/run seeding.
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
            const cancelStart = a.trace.length
            await b.close()
            let cancellation
            await a.until(() => {
                cancellation = a.trace
                    .slice(cancelStart)
                    .filter((frame) => frame.id === protocol.byName.get('CSProtoTeamV2TeamUpdateNotify').id)
                    .map((frame) => protocol.decode(protocol.byId.get(frame.id).rsp, frame.payload))
                    .find((row) => row.reason === 0 && row.team.state === 1)
                return !!cancellation
            })
            assert.equal(room().state, 1)
            assert.equal(
                teams.preparation.get(room().id).status,
                'changed',
                'Real presence loss cancels preparation without waiting for its deadline',
            )
            assert(cancellation)
            assert.equal(
                cancellation.team.member_list.find((member) => member.player_id === b.id).online,
                false,
                'Offline worker/caller must not be projected as online in the full cancellation snapshot',
            )
            b = await connect('worker-b')
            await call(a, 'TeamV2StartPrepare', { team_id: room().id })
            for (const client of [a, b]) await call(client, 'TeamV2Prepare', { team_id: room().id, cancel: false })
            now += 4
            const originalTransact = store.transact,
                originalRead = store.read
            let reads = 0,
                writes = 0
            const count = (fn) => {
                reads = 0
                writes = 0
                try {
                    store.transact = function (...args) {
                        writes++
                        return originalTransact.apply(this, args)
                    }
                    store.read = function (...args) {
                        reads++
                        return originalRead.apply(this, args)
                    }
                    return fn()
                } finally {
                    store.transact = originalTransact
                    store.read = originalRead
                }
            }
            assert.deepEqual(
                count(() => teams.preparation.maintenance(now)),
                [],
            )
            assert.equal(reads, 0)
            assert.equal(writes, 0, 'Not-yet-due preparation must not transact every participant each second')
            now++
            const baseId = protocol.byName.get('CSProtoMultiCampaignBaseInfoSync').id
            for (const client of [a, b]) await client.wait(baseId)
            assert.equal(run().phase, 'loading', 'The real server interval must enter without a new client start RPC')
            for (const client of [a, b]) await call(client, 'MultiCampaignPlayerLoadFinish')
            const compiled = compileSharedTeamTarget(tables, room())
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
            const started = run().encounter.battle_start_time,
                due = started + 360,
                timer = () => store.db.prepare('SELECT * FROM team_v2_run_timers WHERE run_id=?').get(run().id)
            assert.equal(currentTimeoutDeadline(tables, compiled.route.dungeon, started), due)
            assert.equal(
                currentTimeoutDeadline(tables, { failCondition: '2901#360&&3009#1' }, started),
                null,
                'Unknown AND cannot be treated as a satisfied timer',
            )
            assert.equal(timer().due_at, due)
            // Explicit pre-worker ledger qualification:the timer is derived,not an asset.
            store.db.prepare('DELETE FROM team_v2_run_timers WHERE run_id=?').run(run().id)
            teams.runs.timersInitialized = false
            assert.deepEqual(
                count(() => teams.runs.maintenance(now)),
                [],
            )
            assert.equal(timer().due_at, due)
            assert.equal(reads, 0)
            assert.equal(writes, 0, 'Legacy timer reconciliation must not touch player profiles')
            now = due - 1
            assert.deepEqual(
                count(() => teams.runs.maintenance(now)),
                [],
            )
            assert.equal(reads, 0)
            assert.equal(writes, 0)
            await a.close()
            await b.until(() => run().encounter.control?.player_id === b.id)
            const before = structuredClone(run()),
                profiles = [a, b].map((client) => structuredClone(state(client))),
                encode = teams.encodeNotice,
                warn = console.warn
            now = due
            let injected = false
            try {
                teams.encodeNotice = function (name, value, recipient) {
                    if (name === 'CSProtoCurMultiCampaignInfoSync' && value.status === 5) {
                        injected = run().phase === 'failed'
                        throw Error('injected-worker-failure-notice')
                    }
                    return encode(name, value, recipient)
                }
                console.warn = (...args) => warnings.push(args.join(' '))
                assert.deepEqual(teams.runs.maintenance(now), [])
            } finally {
                teams.encodeNotice = encode
                console.warn = warn
            }
            assert(injected)
            assert.deepEqual(run(), before)
            assert.deepEqual(
                [a, b].map((client) => state(client)),
                profiles,
            )
            assert.equal(timer().due_at, due, 'Failed publication must retain the due timer for retry')
            const lossId = protocol.byName.get('CSProtoCurMultiCampaignInfoSync').id
            await b.until(() =>
                b.queue.some(
                    (frame) =>
                        frame.id === lossId &&
                        protocol.decode(protocol.byId.get(frame.id).rsp, frame.payload).status === 5,
                ),
            )
            assert.equal(run().phase, 'failed')
            assert.equal(run().failure.at, due)
            assert.equal(timer(), undefined)
            assert.equal(
                state(a).entrust.run.status,
                4,
                'Offline captain receives a saved failure without borrowing a connection',
            )
            assert.equal(state(b).entrust.run.status, 4)
            assert.deepEqual(run().encounter.entities, before.encounter.entities)
            for (const [i, client] of [a, b].entries())
                assert.deepEqual(state(client).player, profiles[i].player, 'Timeout does not award or debit assets')
            const failed = structuredClone(run())
            await call(b, 'EndDungeonScene', { result: 4 })
            assert.deepEqual(run(), failed, 'Request-side timeout repeats preserve the worker failure receipt')
            assert.deepEqual(
                count(() => teams.runs.maintenance(now + 1)),
                [],
            )
            assert.equal(reads, 0)
            assert.equal(writes, 0)
            assert.deepEqual(run(), failed)
            assert(
                !warnings.some((line) => line.includes('presence omitted') || line.includes('TeamV2 run maintenance:')),
                warnings.join('\n'),
            )
            teams.backend = null
        } finally {
            for (const client of clients) await client.close()
            if (server) await server.close()
            assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'lurukaps-team-worker-'))
            for (const name of fs.readdirSync(directory)) {
                assert.equal(name, 'errors.jsonl')
                fs.unlinkSync(path.join(directory, name))
            }
            fs.rmdirSync(directory)
        }
    },
)
