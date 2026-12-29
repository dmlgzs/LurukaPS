import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { registerWorld } from '../src/handlers/world.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('9126 edits publish only changed pins and new discoveries before packet encoding', () => {
    const handlers = new Map()
    registerWorld((name, fn) => handlers.set(name, fn))
    const [old, added] = tables.get('worldmap_100')
    const marks = [1, 2].map((guid) => ({ guid, map_id: 100000, mark_id: 1, notes: 'test' }))
    const state = {
        world: { map_id: 100 },
        worldMarks: marks,
        worldDiscoveredObjects: [{ map_id: 100, obj_id: old.id }],
    }
    const updates = []
    const c = {
        state,
        tables,
        push: (name, value) => {
            assert.equal(name, 'CSProtoWorldMapMarkListSync')
            updates.push(structuredClone(value))
        },
    }
    handlers.get('WorldObjDiscovery')(c, { u32s: [old.id, added.id, added.id] })
    assert.deepEqual(updates.pop(), { objs: [{ map_id: 100, obj_id: added.id }] })
    handlers.get('WorldMapMarkUpdate')(c, { infos: [{ guid: 2, pos_y: 10, is_set_pos_y: true }] })
    assert.deepEqual(updates.pop(), { marks: [marks[1]] })
    handlers.get('WorldMapTracePointSet')(c, { u32: 2 })
    assert.deepEqual(updates.pop(), { trace: 2 })
    handlers.get('WorldMapMarkDel')(c, { guids: [2] })
    assert.deepEqual(updates.pop(), { trace: 0, del_mark_list: [2] })
    assert.equal(state.worldMarks.length, 1)
    assert.equal(state.worldDiscoveredObjects.length, 2)
})
function fixture() {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, r = {}) => {
        const e = protocol.byName.get(`CSProto${name}`)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, r) }).map((packet) => ({
            id: packet.id,
            data: protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        }))
    }
    call('EnterGame', { open_id: 'world-marks' })
    return { store, session, call, state: () => store.load(session.id).state, close: () => store.close() }
}
test('WorldMapPlayerRevive restores owned and trial hero battle state and syncs it', () => {
    const f = fixture()
    try {
        f.store.transact(f.session.id, 0, (s) => {
            for (const battle of s.player.heros_info.battle_infos) {
                battle.hp = 0
                battle.sp = 0
                battle.alive_state = 1
            }
        })
        const packets = f.call('WorldMapPlayerRevive'),
            state = f.state()
        assert(state.player.heros_info.battle_infos.every((b) => b.hp > 0 && b.sp >= 0 && b.alive_state === 0))
        assert(packets.some((p) => p.id === 9118))
        assert(packets.some((p) => p.id === 10009))
    } finally {
        f.close()
    }
})
test('9127 counts pins per map, permits edits at capacity and checks icon and client text width', () => {
    const f = fixture()
    try {
        const limit = Number(tables.get('game').find((r) => r.title === 'MAP_MARK_LIMIT').value)
        const input = { map_id: 100000, mark_id: 1, notes: 'A' }
        f.store.transact(f.session.id, 0, (s) => {
            s.worldMarks = Array.from({ length: limit }, (_, i) => ({ ...input, guid: i + 1 }))
            s.worldMarkNextGuid = limit + 1
        })
        const add = (data) => f.call('WorldMapMarkAdd', { ...input, ...data }).find((p) => p.id === 9127).data
        const before = structuredClone(f.state())
        assert.throws(() => add({}), { code: ErrorCode.MapMarkCountLimit })
        assert.throws(() => add({ guid: limit + 5 }), { code: ErrorCode.MapMarkCountLimit })
        assert.throws(() => add({ guid: 1, mark_id: 99999 }), { code: ErrorCode.WorldMapMarkUpdateParamError })
        const name = '星'.repeat(9) + 'A🌠'
        assert.throws(() => add({ guid: 1, notes: name + 'x' }), { code: ErrorCode.MapMarkDecLenLimit })
        assert.deepEqual(f.state(), before)
        assert.equal(add({ guid: 1, notes: name }).notes, name)
        assert.equal(add({ map_id: 101000 }).guid, limit + 1)
        assert.equal(f.state().worldMarks.length, limit + 1)
    } finally {
        f.close()
    }
})

test('9130 applies sampled height without undoing newer 9127 edits, rejects mismatched batches atomically', () => {
    const f = fixture()
    try {
        const add = (data) =>
            f
                .call('WorldMapMarkAdd', { map_id: 100000, mark_id: 1, notes: 'first', ...data })
                .find((p) => p.id === 9127).data
        const { guid } = add({})
        const other = add({})
        add({ guid, notes: 'edited', mark_id: 2 })
        const sample = { guid, map_id: 100000, mark_id: 1, notes: 'first', pos_y: 37, is_set_pos_y: true }
        const apply = (infos) => f.call('WorldMapMarkUpdate', { infos }).find((p) => p.id === 9130).data.infos
        const before = structuredClone(f.state())
        assert.throws(() => apply([sample, { ...sample, guid: other.guid, map_id: 101000 }]), {
            code: ErrorCode.WorldMapMarkUpdateParamError,
        })
        assert.deepEqual(f.state(), before)
        const [changed] = apply([sample])
        assert.equal(changed.pos_y, 37)
        assert.equal(changed.is_set_pos_y, true)
        assert.equal(changed.notes, 'edited')
        assert.equal(changed.mark_id, 2)
        assert.equal(f.state().worldMarks.find((r) => r.guid === guid).notes, 'edited')
    } finally {
        f.close()
    }
})

test('world map marks add, update, trace, delete and persist through map entry', () => {
    const f = fixture()
    try {
        const added = f
            .call('WorldMapMarkAdd', {
                guid: 0,
                map_id: 100000,
                mark_id: 1,
                pos: '1,2,3',
                notes: 'test',
                pos_x: 10,
                pos_y: 20,
                pos_z: 30,
                area_id: 2,
                is_set_pos_y: true,
            })
            .find((p) => p.id === 9127)
        assert(added)
        const guid = added.data.guid
        assert(guid > 0)
        assert.equal(f.state().worldMarks.length, 1)
        const updated = f
            .call('WorldMapMarkUpdate', { infos: [{ guid, pos_y: 99, is_set_pos_y: true }] })
            .find((p) => p.id === 9130)
        assert.equal(updated.data.infos[0].pos_y, 99)
        assert.equal(f.state().worldMarks[0].pos_y, 99)
        const traced = f.call('WorldMapTracePointSet', { u32: guid }).find((p) => p.id === 9126)
        assert.equal(traced.data.trace, guid)
        const entered = f
            .call('EnterWorldMap', { map_id: f.state().world.map_id, point_id: f.state().world.point_id })
            .find((p) => p.id === 9126)
        assert.equal(entered.data.marks[0].guid, guid)
        assert.equal(entered.data.trace, guid)
        const deleted = f.call('WorldMapMarkDel', { guids: [guid] }),
            sync = deleted.find((p) => p.id === 9126)
        assert.deepEqual(sync.data.del_mark_list, [guid])
        assert.equal(f.state().worldMarks.length, 0)
        assert.equal(f.state().worldMarkTrace, 0)
    } finally {
        f.close()
    }
})
test('a /tp marker teleports above its point and is not saved', () => {
    const f = fixture()
    try {
        const height = Number(
            tables.get('game').find((row) => row.title === 'MAP_MARK_HEIGHT_DIFFERENCE')?.value ?? 4.5,
        )
        const packets = f.call('WorldMapMarkAdd', {
            guid: 0,
            map_id: 100000,
            mark_id: 1,
            pos: '12,34,56',
            notes: '/tp',
            pos_x: 12,
            pos_y: 34,
            pos_z: 56,
            is_set_pos_y: true,
        })
        const state = f.state(),
            response = packets.find((packet) => packet.id === 9127),
            markSyncs = packets.filter((packet) => packet.id === 9126)
        assert(response)
        assert.equal((state.worldMarks ?? []).length, 0)
        assert.deepEqual(state.world.pos, { x: 1200, y: Math.round((34 + height) * 100), z: 5600 })
        assert(markSyncs.at(-1).data.del_mark_list.includes(response.data.guid))
    } finally {
        f.close()
    }
})
