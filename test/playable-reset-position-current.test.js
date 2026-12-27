import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'

test('current solo9410 transfers task and world playable positions without restarting their graphs or awarding progress', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        graphs = new TaskGraphs(tables),
        now = 1800000000,
        game = new Game(protocol, store, tables, { clock: () => now })
    let sequence = 1
    const call = (name, value = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            assert(entry, name)
            return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, value) })
        },
        state = () => store.load(session.id).state,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        named = (packet) => protocol.byId.get(packet.id).name,
        checkTransfer = (packets, expected, before) => {
            assert.deepEqual(packets.map(named), ['CSProtoWorldMapSync', 'CSProtoPlayableResetPosition'])
            assert.deepEqual(decode(packets[1]), {})
            const notice = decode(packets[0]),
                player = notice.map_info.players[0]
            assert.equal(notice.cmd, 19)
            assert.equal(notice.map_id, before.world.map_id)
            assert.equal(player.player_id, session.id)
            assert.deepEqual(player.move[0].pos, expected)
            assert.equal(player.move[0].move_status, 1)
            assert.equal(player.move[0].angle, before.world.angle)
            assert.equal(player.mount, before.world.mount ?? '0')
            assert.equal(player.status, before.world.status ?? 0)
            assert(!Object.hasOwn(player, 'group'))
            assert.equal(notice.map_info.objs.length, 0)
            const after = state()
            assert.deepEqual(after.world.pos, expected)
            for (const key of [
                'tasks',
                'taskRecords',
                'player',
                'pets',
                'worldObjects',
                'playableRuns',
                'playableFinishes',
                'playableStageClaims',
                'playableSaves',
                'combat',
            ])
                assert.deepEqual(after[key], before[key], key)
            assert.deepEqual({ ...after.world, pos: null }, { ...before.world, pos: null })
        }
    // A manual scene/task checkpoint can wake unrelated automatic tasks.
    // 9408 is read-only now. Settle those observers before measuring 9410.
    const prepareScene = (id) => {
        call('PlayableUploadSaveData', { key_id: 1, save_data: [] })
        call('PlayableGetSaveData', { play_ids: [id] })
    }
    try {
        call('EnterGame', { open_id: 'solo-current-playable-reset' })
        store.transact(session.id, 0, (draft) => {
            draft.world.map_id = 100
            draft.world.angle = 12300
            draft.world.pos = { x: 59000, y: 22000, z: -28000 }
            draft.tasks = [
                {
                    task_id: 106015,
                    nodes: [makeNode(graphs.get(106015), 8, draft)],
                    finish_nodes: [],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: now,
                },
            ]
        })
        prepareScene(62035)
        // The current graph may send transport before PlayableStart, and object0
        // may be omitted on the protobuf wire. It is not an invalid object ID.
        const expected = { x: 58248, y: 21167, z: -28433 },
            initial = state()
        checkTransfer(call('PlayableResetPosition', { play_id: 62035 }), expected, initial)
        call('PlayableStart', { u32: 62035 })
        call('PlayableCancel', { playId: 62035 })
        store.transact(session.id, 0, (draft) => {
            // Failure tip outputs may already cancel the local task flow before
            // the later button callback. Preserve only this scene's admission.
            draft.tasks = []
            draft.world.pos = { x: 60000, y: 20000, z: -20000 }
        })
        prepareScene(62035)
        const before = state(),
            packet = game.packet
        try {
            game.packet = function (name, value, ...args) {
                if (name === 'CSProtoWorldMapSync' && value.cmd === 19) throw Error('injected-playable-reset-sync')
                return packet.call(this, name, value, ...args)
            }
            assert.throws(() => call('PlayableResetPosition', { play_id: 62035 }), /injected-playable-reset-sync/)
        } finally {
            game.packet = packet
        }
        assert.deepEqual(state(), before, 'Publishing failure must roll back the authoritative position')
        checkTransfer(call('PlayableResetPosition', { play_id: 62035 }), expected, before)
        const duplicateBefore = state()
        checkTransfer(call('PlayableResetPosition', { play_id: 62035 }), expected, duplicateBefore)
        const untouched = state()
        assert.throws(
            () => call('PlayableResetPosition', { play_id: 62035, object_id: 0xffffffff }),
            (error) => error.code === ErrorCode.PlayableSubPosition,
        )
        assert.deepEqual(state(), untouched)
        // One necessary ordinary-world leaf: its root differs greatly from the
        // playable table. Never use the table root for a world-created instance.
        assert.throws(
            () => call('PlayableResetPosition', { play_id: 62071 }),
            (error) => error.code === ErrorCode.PlayableBasePosition,
            'Map100 has two different roots',
        )
        call('EnterWorldMap', { map_id: 100 })
        assert.equal(state().playableResetOrigins, undefined)
        assert.throws(
            () => call('PlayableResetPosition', { play_id: 62035 }),
            (error) => error.code === ErrorCode.PlayableNotStart,
        )
        store.transact(session.id, 0, (draft) => {
            draft.world.map_id = 6226
            draft.world.pos = { x: 40000, y: 24000, z: 10000 }
        })
        prepareScene(62071)
        const placed = tables.get('worldmap_6226').find((row) => row.expandId === 62071),
            worldBefore = state()
        assert.notEqual(placed.position, tables.find('playable', 62071).position)
        checkTransfer(call('PlayableResetPosition', { play_id: 62071 }), { x: 46424, y: 24417, z: 10010 }, worldBefore)
    } finally {
        store.close()
    }
})
