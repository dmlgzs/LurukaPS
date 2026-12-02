import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { currentAutoRunPlayableSources } from '../src/auto-run-playable-source.js'

test('one current GM-reachable AutoRun entrance admits its table parameter without treating expandId0 as playable identity', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    const name = 'current-autorun-source'
    store.login(name, (id, open) => {
        const state = seedPlayer(tables, id, open, { mode: 'sandbox' })
        // Explicit advanced GM checkpoint, not natural new-account/story qualification.
        state.tasks = []
        state.taskRecords = tables
            .get('task')
            .filter((r) => r.type === 1)
            .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
        state.characterCustomized = true
        return state
    })
    const game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let sequence = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        assert(entry)
        return game.dispatch(session, {
            id: entry.id,
            seq: sequence++,
            payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(session.id).state,
        sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    try {
        call('EnterGame', { open_id: name })
        call('GMCommand', { command: Buffer.from('tp 92201').toString('base64') })
        call('MapLoadFinish')
        assert.equal(state().world.map_id, 922)
        const world = new WorldObjectCatalog(tables),
            source = world.get('worldmap_922').find((r) => r.id === 400358)
        assert.equal(source.expandId, 0)
        assert.equal(tables.find('world_interact', 4116).interactAction, 111)
        assert.equal(source.interactOverrideParams, '547')
        const manager = state().player.group_mgrs.find((r) => r.type === 1),
            actor = manager.groups.find((g) => g.id === manager.cur_group).control,
            xyz = source.position.split('|').map((value) => Math.round(Number(value) * 100))
        call('StateUpdate', {
            move_msg: {
                map_id: 922,
                move: [
                    {
                        uuid: actor,
                        info: {
                            pos: { x: xyz[0], y: xyz[1], z: xyz[2] },
                            angle: 0,
                            timestamp: '1800000000000',
                            move_status: 1,
                        },
                    },
                ],
            },
        })
        assert.deepEqual(state().world.pos, { x: xyz[0], y: xyz[1], z: xyz[2] })
        assert.equal(tables.find('playable', 541), undefined)
        const located = currentAutoRunPlayableSources(tables, world, state(), 547)
        assert.equal(located.length, 1)
        assert.equal(located[0].object_id, source.id)
        assert.equal(tables.find('playable', 544).type, 35)
        assert.deepEqual(currentAutoRunPlayableSources(tables, world, state(), 544), [])
        const hidden = state()
        hidden.worldObjects ??= {}
        hidden.worldObjects['922:400358'] = { active: false }
        assert.deepEqual(currentAutoRunPlayableSources(tables, world, hidden, 547), [])
        const tupleWorld = { get: () => [{ ...source, interactOverrideParams: 'unused#547' }] }
        assert.equal(currentAutoRunPlayableSources(tables, tupleWorld, state(), 547).length, 1)
        const before = state(),
            stored = sql(),
            encode = protocol.encode,
            replyType = protocol.byName.get('CSProtoPlayableSync').rsp
        protocol.encode = function (name, ...args) {
            if (name === replyType) throw Error('autorun source sync codec failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => call('PlayableStart', { u32: 547 }), /autorun source sync codec failure/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), stored)
        const packets = call('PlayableStart', { u32: 547 }),
            after = state()
        assert.equal(after.playableRuns[547].status, 1)
        assert.equal(after.playableRuns[547].map_id, 922)
        const sync = packets.find((p) => p.id === protocol.byName.get('CSProtoPlayableSync').id)
        const data = protocol.decode(replyType, sync.payload)
        assert.equal(data.all_sync, false)
        assert(data.plays.some((p) => p.play_id === 547 && p.status === 1))
        assert(
            packets.indexOf(sync) < packets.findIndex((p) => p.id === protocol.byName.get('CSProtoPlayableStart').id),
        )
        assert.deepEqual(after.player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(after.player.attr_infos, before.player.attr_infos)
        assert.deepEqual(after.pets, before.pets)
        assert(!after.playableFinishes?.[547])
        const committed = state(),
            committedSQL = sql()
        assert.throws(
            () => call('PlayableStart', { u32: 541 }),
            (e) => Number.isInteger(e.code),
        )
        assert.deepEqual(state(), committed)
        assert.deepEqual(sql(), committedSQL)
        assert.throws(
            () => call('PlayableStart', { u32: 544 }),
            (e) => Number.isInteger(e.code),
        )
        assert.deepEqual(state(), committed)
        assert.deepEqual(sql(), committedSQL)
        // Wumi's success event calls SetPlayableUnitFinish: complete stepMax
        // through 9406, then 9404 with the fresh unit's default score 0.
        // It does not bypass the step gate or provide a per-board archive.
        assert.equal(tables.find('playable', 547).stepMax, 10)
        assert.equal(tables.find('playable', 547).stepRewards, '')
        assert.equal(tables.find('playable', 547).statusReward, '')
        assert.throws(() => call('PlayableFinish', { playId: 547, score: 0 }), /not completed its steps/)
        assert.deepEqual(state(), committed)
        assert.deepEqual(sql(), committedSQL)
        const steps = call('PlayableStep', {
            playId: 547,
            is_step: true,
            finish_step: 10,
            pos: { x: xyz[0], y: xyz[1], z: xyz[2] },
        })
        const stepSync = steps.find((p) => p.id === protocol.byName.get('CSProtoPlayableSync').id),
            completeSync = protocol.decode(replyType, stepSync.payload)
        assert.equal(completeSync.all_sync, false)
        assert(completeSync.plays.some((p) => p.play_id === 547 && p.status === 2 && p.finish_step === 10))
        assert(steps.indexOf(stepSync) < steps.findIndex((p) => p.id === protocol.byName.get('CSProtoPlayableStep').id))
        const rootBeforeFinish = structuredClone(state().worldObjects),
            finishPackets = call('PlayableFinish', { playId: 547, score: 0, pos: { x: 0, y: 0, z: 0 } }),
            finishSync = finishPackets.find((p) => p.id === protocol.byName.get('CSProtoPlayableSync').id),
            finishData = protocol.decode(replyType, finishSync.payload),
            finishReply = finishPackets.find((p) => p.id === protocol.byName.get('CSProtoPlayableFinish').id),
            finishAck = protocol.decode(protocol.byName.get('CSProtoPlayableFinish').rsp, finishReply.payload)
        assert.equal(state().playableRuns[547].status, 3)
        assert.equal(state().playableFinishes[547].score, 0)
        assert.equal(state().playableFinishes[547].reward_info, 0)
        assert.equal(finishData.all_sync, false)
        assert(finishData.finish.some((p) => p.play_id === 547 && p.score === 0 && p.reward_info === 0))
        assert(finishPackets.indexOf(finishSync) < finishPackets.indexOf(finishReply))
        assert.deepEqual(finishAck.reward.rewards, [])
        assert.deepEqual(finishAck.drop_id, [])
        assert.deepEqual(state().worldObjects, rootBeforeFinish)
        assert.deepEqual(state().world.pos, after.world.pos)
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(state().player.attr_infos, before.player.attr_infos)
        assert.deepEqual(state().pets, before.pets)
        assert.deepEqual(JSON.parse(sql().state).playableFinishes[547], state().playableFinishes[547])
        const savedFinish = structuredClone(state().playableFinishes[547])
        call('PlayableFinish', { playId: 547, score: 0, pos: { x: 0, y: 0, z: 0 } })
        assert.deepEqual(state().playableFinishes[547], savedFinish)
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        // Re-login reconstructs the durable completion; no fabricated reward
        // claim is sent because SyncPlayableRewardClaim returns early on [] .
        const resumed = {},
            enter = protocol.byName.get('CSProtoEnterGame')
        game.dispatch(resumed, { id: enter.id, seq: 1, payload: protocol.encode(enter.req, { open_id: name }) })
        assert.deepEqual(store.load(resumed.id).state.playableFinishes[547], savedFinish)
    } finally {
        store.close()
    }
})
