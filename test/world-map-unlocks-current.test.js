import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { modelCommand } from './pet-model-fixture.js'
import { worldMapUnlocked } from '../src/world-map-unlocks.js'
import { worldSearchVisible } from '../src/world-search-visible.js'
import { worldCondition } from '../src/handlers/world-objects.js'

test('9123 publishes the current map set once on grid entry and again on level unlock', (t) => {
    const f = achievementFixture('grid-map-unlocks')
    t.after(() => f.store.close())
    const maps = (frames) =>
        frames.filter((p) => p.id === 9123).map((p) => f.protocol.decode(f.protocol.byId.get(9123).rsp, p.payload))
    const grid = () => f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    const level = (n) => f.call('GMCommand', modelCommand('level', [n]))
    assert.deepEqual(maps(level(24)), [])
    f.store.transact(f.session.id, 0, (s) => {
        s.world.map_id = 100
        s.taskRecords = [...(s.taskRecords ?? []), { task_id: 106009, count: 1, time: 1 }]
    })
    const points = structuredClone(f.state().world.points)
    const first = grid()
    assert.deepEqual(maps(first), [{ is_full: true, map_ids: [100] }])
    assert.deepEqual(
        first.map((p) => p.id),
        [9123, 9103, 9171],
    )
    assert.deepEqual(maps(grid()), [])
    assert.deepEqual(maps(level(25)), [{ is_full: true, map_ids: [100, 101] }])
    assert.deepEqual(maps(level(26)), [])
    assert.deepEqual(f.state().world.points, points)
})

test('9171 failed grid encoding leaves the unlock snapshot pending on the transaction path', (t) => {
    const f = achievementFixture('grid-unlock-retry')
    t.after(() => f.store.close())
    f.game.queryReadOptimization = false
    f.store.transact(f.session.id, 0, (s) => {
        s.world.map_id = 100
        s.world.unlockAllMaps = true
    })
    const grid = () => f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(9103).rsp) throw Error('grid-encode')
            return encode.call(this, type, ...args)
        }
        assert.throws(grid, /grid-encode/)
    } finally {
        f.protocol.encode = encode
    }
    assert(!f.session.worldGridActive)
    const order = () =>
        grid()
            .map((p) => p.id)
            .filter((id) => [9103, 9123, 9171].includes(id))
    assert.deepEqual(order(), [9123, 9103, 9171])
    assert.deepEqual(order(), [9103, 9171])
})

test('9123 follows WorldMapUnlock instead of recursing into area 2554 after table upgrade', () => {
    const tables = {
        get: () => [{ exploreMap: 1, sceneId: 101, unlockCondition: '2554#101#1' }],
        find: () => ({ WorldMapUnlock: '2004#20||2007#106023' }),
    }
    const state = { player: { basic_info: { lv: 19 } } }
    const item = { id: 2500143, cityId: 101, appearCond: '2554#101#1' }
    const visible = () => worldSearchVisible(item, undefined, state, { tables })
    assert.equal(visible(), false)
    assert.equal(worldCondition('2554#101#0', state, tables), true)
    assert.equal(worldCondition('2554#204#0', state, tables), false)
    assert.equal(worldMapUnlocked(tables, state, 101), false)
    state.taskRecords = [{ task_id: 106023, count: 1 }]
    assert.equal(visible(), true)
    assert.equal(worldCondition('2554#101#0', state, tables), false)
    assert.equal(worldMapUnlocked(tables, state, 101), true)
    state.taskRecords = []
    state.player.basic_info.lv = 20
    assert.equal(worldMapUnlocked(tables, state, 101), true)
    assert.equal(worldMapUnlocked(tables, state, 204), false)
})
