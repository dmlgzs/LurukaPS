import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode, asList } from '../src/tasks.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { ErrorCode } from '../src/error-codes.js'

test('current solo9501 rebuilds failed story,teaching and single-commission entries without losing progress or duplicating attempts', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        graphs = new TaskGraphs(tables)
    let now = 1800000000,
        seq = 1
    const game = new Game(protocol, store, tables, { clock: () => now }),
        call = (name, value = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            assert(entry, name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        run = () => state().storyCampaign,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        named = (packet) => protocol.byId.get(packet.id).name,
        hero = () => currentMapFormation(state()).control,
        life = () => state().player.heros_info.battle_infos.find((row) => row.hero_id === hero().guid),
        die = () =>
            call('BattleInfoReduce', {
                base_time: String(now * 1000 + 20),
                uint64_dic: [hero().guid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '1', hp_change: -0x7fffffff, dmg_inc_id: ++seq } }],
            })
    try {
        call('EnterGame', { open_id: 'solo-campaign-restart-current' })
        assert.throws(
            () => call('CampaignRestart'),
            (error) => error.code === ErrorCode.DungeonNotIn,
        )
        const parent = graphs.get(106023),
            outside = tables.position(tables.find('world_borthpos', 20001)),
            exteriorRow = tables.get('worldmap_200')[0],
            exteriorKey = '200:' + exteriorRow.id
        store.transact(session.id, 0, (draft) => {
            // Explicit current parent checkpoint,not a replay of preceding main quests.
            draft.tasks = [
                {
                    task_id: 106023,
                    nodes: [makeNode(parent, 5, draft)],
                    finish_nodes: [],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: now,
                },
            ]
            ;(draft.taskEpochs ??= {})[106023] = 1
            Object.assign(draft.world, outside)
            ;(draft.worldObjects ??= {})[exteriorKey] = {
                obj_id: exteriorRow.id,
                active: false,
                complete: true,
                state_data: { step: 1, complete: true },
            }
        })
        const exterior = structuredClone(state().worldObjects[exteriorKey])
        call('CampaignCreate', { group_id: 217, difficulty: 1 })
        assert.equal(run().dungeon_id, 10069)
        const first = run().instance_id,
            returnWorld = structuredClone(run().return_world),
            epoch = state().taskEpochs[500001],
            internal = graphs.get(500001),
            initialInternal = structuredClone(state().tasks.find((row) => row.task_id === 500001)),
            progressed = asList(internal.nodes.get(initialInternal.nodes[0].node_id).nextNodeIdList)[0]
        call('TaskNodeTargetWayPointId', { task_id: 500001, node_id: 12, waypoint_id: 12002 })
        call('StartDungeonClientOk')
        die()
        assert.equal(life().hp, 0)
        store.transact(session.id, 0, (draft) => {
            const task = draft.tasks.find((row) => row.task_id === 500001)
            task.nodes = [makeNode(internal, progressed, draft)]
            task.finish_nodes = [
                ...new Set([...initialInternal.finish_nodes, ...initialInternal.nodes.map((node) => node.node_id)]),
            ]
            const key = Object.keys(draft.worldObjects).find((key) => key.startsWith(run().map_id + ':'))
            if (key) {
                draft.worldObjects[key].complete = true
                draft.worldObjects[key].state_data = { step: 1, complete: true }
            }
        })
        call('EndDungeonScene', { result: 4 })
        const failed = structuredClone(run()),
            before = structuredClone(state())
        now++
        assert.equal(
            call('EndDungeonScene', { result: 4 }).filter((packet) => named(packet) === 'CSProtoCampaignInfoSync')
                .length,
            0,
        )
        assert.deepEqual(run(), failed, 'Repeated loss must not reopen the failure page or extend its time')
        const packet = game.packet
        let injected = false
        try {
            game.packet = function (name, value, ...args) {
                if (name === 'CSProtoWorldMapSync' && value.cmd === 49) {
                    injected = true
                    throw Error('injected-solo-restart-world')
                }
                return packet.call(this, name, value, ...args)
            }
            assert.throws(() => call('CampaignRestart'), /injected-solo-restart-world/)
        } finally {
            game.packet = packet
        }
        assert(injected)
        assert.deepEqual(state(), before, 'Deep world-publish failure rolls back tasks,life,counters and map objects')
        const restarted = call('CampaignRestart'),
            fresh = run(),
            world = restarted.find((packet) => named(packet) === 'CSProtoWorldMapSync'),
            info = restarted
                .filter((packet) => named(packet) === 'CSProtoCampaignInfoSync')
                .map(decode)
                .at(-1)
        assert.equal(fresh.instance_id, first + 1)
        assert.equal(fresh.status, 2)
        assert.equal(fresh.restart_of, first)
        assert.equal(fresh.restart_pending_load, true)
        assert.equal(fresh.map_id, 6209)
        assert.equal(decode(world).cmd, 49)
        assert.equal(info.status, 2)
        assert.equal(info.cur_scene_id, 6209)
        assert.deepEqual(fresh.completed_scenes, [])
        assert.deepEqual(fresh.return_world, returnWorld)
        assert.deepEqual(state().lastCampaignRestart.prior, failed)
        assert.equal(state().taskEpochs[500001], epoch + 1)
        const active = state().tasks.find((row) => row.task_id === 500001)
        assert.deepEqual(
            active.nodes.map((row) => row.node_id),
            initialInternal.nodes.map((row) => row.node_id),
        )
        assert.deepEqual(active.finish_nodes, initialInternal.finish_nodes)
        assert.equal(
            active.nodes[0].target_waypoint_id,
            undefined,
            'A new task attempt cannot inherit the old selected waypoint',
        )
        assert.equal(state().tasks.find((row) => row.task_id === 106023).nodes[0].client_before, false)
        assert.equal(life().alive_state, 0)
        assert(life().hp > 0)
        assert(!Object.hasOwn(life(), 'final_blow_guid'))
        assert.equal(life().sp, before.player.heros_info.battle_infos.find((row) => row.hero_id === hero().guid).sp)
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(state().storyCampaignClears, before.storyCampaignClears)
        assert.deepEqual(state().worldObjects[exteriorKey], exterior)
        assert(
            Object.entries(state().worldObjects)
                .filter(([key]) => key.startsWith('6209:'))
                .every(([, row]) => !row.complete),
        )
        const serial = fresh.instance_id,
            saved = structuredClone(state())
        assert.equal(call('CampaignRestart').filter((packet) => named(packet) === 'CSProtoWorldMapSync').length, 0)
        assert.deepEqual(state(), saved)
        call('StartDungeonClientOk')
        assert.equal(run().restart_pending_load, undefined)
        assert.throws(
            () => call('CampaignRestart'),
            (error) => error.code === ErrorCode.DungeonNotIn,
        )
        assert.equal(run().instance_id, serial)
        call('CampaignQuit')
        assert.deepEqual(state().world.pos, returnWorld.pos)
        assert(!state().storyCampaign)

        // Teaching uses the same native9501 failure button but a different
        // legitimate entry producer. Only its failure/restart leaf is exercised.
        call('TeachStart', { id: 202 })
        const teaching = run().instance_id,
            teachReturn = structuredClone(run().return_world),
            records = structuredClone(state().teachingRecords)
        call('StartDungeonClientOk')
        die()
        call('EndDungeonScene', { result: 4 })
        const teachingPackets = call('CampaignRestart')
        assert.equal(run().instance_id, teaching + 1)
        assert.equal(run().teaching_id, 202)
        assert.equal(run().status, 2)
        assert.deepEqual(run().return_world, teachReturn)
        assert.deepEqual(state().teachingRecords, records, 'Restart cannot manufacture a teaching clear/reward')
        assert(life().hp > 0)
        assert(teachingPackets.some((packet) => named(packet) === 'CSProtoWorldMapSync' && decode(packet).cmd === 49))
        call('CampaignQuit')
        // Current dungeon_entrust also has real type2 scenes. The same native
        // failure button must not be routed to the multiplayer11850 adapter.
        call('EnterEntrust', { entrust_id: 1 })
        const commission = state().entrust.run.instance_id,
            commissionReturn = structuredClone(state().entrust.run.return_world),
            commissionStage = state().entrust.run.stage_index
        call('StartDungeonClientOk')
        die()
        call('EndDungeonScene', { result: 4 })
        const balances = structuredClone(state().player.sbag_infos),
            commissionPackets = call('CampaignRestart')
        assert.equal(state().entrust.run.instance_id, commission + 1)
        assert.equal(state().entrust.run.status, 2)
        assert.equal(state().entrust.run.stage_index, commissionStage)
        assert.deepEqual(state().entrust.run.return_world, commissionReturn)
        assert.equal(state().lastCampaignRestart.kind, 'entrust')
        assert(life().hp > 0)
        assert.deepEqual(state().player.sbag_infos, balances)
        assert(commissionPackets.some((packet) => named(packet) === 'CSProtoWorldMapSync' && decode(packet).cmd === 49))
        assert.equal(call('CampaignRestart').filter((packet) => named(packet) === 'CSProtoWorldMapSync').length, 0)
        call('StartDungeonClientOk')
        assert.equal(state().entrust.run.restart_pending_load, undefined)
        assert.throws(
            () => call('CampaignRestart'),
            (error) => error.code === ErrorCode.DungeonNotIn,
        )
        assert.equal(game.teamV2.backend, null, 'No multiplayer capability is enabled')
    } finally {
        store.close()
    }
})
