import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('a markerless legacy account can claim one current static puzzle chest and retain its bound exploration receipt through login', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        objects = new WorldObjectCatalog(tables),
        source = objects.object(101, 400788),
        goal = tables.find('explore', 101003703),
        account = 'legacy-static-chest-current'
    assert.equal(source.spawner.objectType, 18)
    assert.equal(source.row.worldAreaIds, '101003')
    assert.equal(source.row.initStatus, 0)
    assert.equal(source.row.appearCond, '')
    assert.equal(source.row.disappearCond, '')
    assert.equal(source.row.statusReward, '6005303')
    assert.equal(goal.condition, '13125|101|101003|18|1')
    const checkpoint = store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        // A synthetic, legal advanced-account checkpoint with the pre-marker
        // save shape. This is not a real UID copy or a natural story replay.
        delete state.starterProfile
        state.characterCustomized = true
        state.tasks = []
        state.taskRecords = tables
            .get('task')
            .filter((r) => r.type === 1)
            .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
        const birth = tables.get('world_borthpos').find((r) => r.cityId === 101 && r.mainPoint === 1)
        state.world.map_id = 101
        state.world.point_id = birth.id
        state.world.pos = { ...source.pos }
        state.worldChestHistory = { version: 1, total: 3 }
        state.exploration = { map_info: [{ map_id: 101, lv: 3, exp: 12, time: 1, rewards: [1] }], mission_info: [] }
        return state
    })
    const game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (name, request = {}, target = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(target, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(checkpoint.id).state,
        sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(checkpoint.id),
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
    try {
        call('EnterGame', { open_id: account })
        assert.equal(Object.hasOwn(state(), 'starterProfile'), false)
        const before = state(),
            beforeSQL = sql(),
            height = tables.find('world_item', source.spawner.resourceId)?.rewardHeight ?? 0,
            requestPos = { ...source.pos, y: Math.trunc((Number(source.row.position.split('|')[1]) + height) * 100) },
            request = {
                objs: [
                    {
                        obj: { obj_id: source.row.id, complete: true, state_data: {}, pos: requestPos },
                        pos: requestPos,
                        interact_id: 90,
                        interact_type: 0,
                    },
                ],
            },
            encode = protocol.encode,
            syncType = protocol.byName.get('CSProtoWorldExplorationSync').rsp
        protocol.encode = function (name, ...args) {
            if (name === syncType) throw Error('legacy chest exploration codec failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => call('WorldObjInteract', request), /legacy chest exploration codec failure/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSQL)
        const out = call('WorldObjInteract', request),
            progress = out.find((p) => p.id === protocol.byName.get('CSProtoWorldExplorationSync').id),
            ack = out.find((p) => p.id === protocol.byName.get('CSProtoWorldObjInteract').id),
            playerSync = out.find((p) => p.id === protocol.byName.get('CSProtoSyncPlayerData').id)
        assert(progress && ack && playerSync)
        assert(out.indexOf(playerSync) < out.indexOf(progress))
        assert(out.indexOf(progress) < out.indexOf(ack))
        assert.deepEqual(decode(progress).mission_info, [{ exploration_id: goal.id, num: 1, complete: false }])
        assert.equal(
            state().exploration.map_info.find((r) => r.map_id === 101).exp,
            before.exploration.map_info.find((r) => r.map_id === 101).exp + goal.exploreexp,
        )
        assert.deepEqual(state().exploration.map_info.find((r) => r.map_id === 101).rewards, [1])
        assert.equal(state().worldChestHistory.total, 4)
        assert.equal(state().dailyActive.week.counts[12072], (before.dailyActive.week.counts[12072] ?? 0) + 1)
        assert(state().worldObjects['101:400788'].complete)
        assert(state().worldObjects['101:400788'].claims.complete)
        assert.match(state().worldObjects['101:400788'].claims.regional_puzzle_source_v1, /^[a-f0-9]{64}$/)
        assert(!Object.hasOwn(decode(ack).objs[0].obj, 'claims'))
        assert(decode(ack).objs[0].rewards.rewards.length > 0)
        assert.equal(decode(ack).objs[0].rewards.src, 120)
        assert.deepEqual(decode(ack).objs[0].drop_ids, [6005303])
        const completed = state(),
            persisted = JSON.parse(sql().state),
            receipt = completed.regionalPuzzleExploration.entries['101:400788']
        assert.deepEqual(persisted.worldObjects['101:400788'], completed.worldObjects['101:400788'])
        assert.deepEqual(persisted.regionalPuzzleExploration.entries['101:400788'], receipt)
        assert.deepEqual(state().world.pos, before.world.pos)
        const repeated = call('WorldObjInteract', request)
        assert(!repeated.some((p) => p.id === protocol.byName.get('CSProtoWorldExplorationSync').id))
        assert.deepEqual(state().player.sbag_infos, completed.player.sbag_infos)
        assert.deepEqual(state().ornaments, completed.ornaments)
        assert.equal(state().worldChestHistory.total, 4)
        assert.equal(state().exploration.mission_info.find((r) => r.exploration_id === goal.id).num, 1)
        const resumed = {},
            login = call('EnterGame', { open_id: account }, resumed),
            snapshot = login.find((p) => p.id === protocol.byName.get('CSProtoWorldExplorationSync').id)
        assert.equal(decode(snapshot).mission_info.find((r) => r.exploration_id === goal.id).num, 1)
        assert.deepEqual(state().regionalPuzzleExploration.entries['101:400788'], receipt)
        assert.deepEqual(state().player.sbag_infos, completed.player.sbag_infos)
        assert.deepEqual(state().ornaments, completed.ornaments)
        assert.equal(state().worldChestHistory.total, 4)
        assert.equal(Object.hasOwn(state(), 'starterProfile'), false)
    } finally {
        store.close()
    }
})
