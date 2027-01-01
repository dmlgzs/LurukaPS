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
    assert.deepEqual(maps(grid()), [{ is_full: true, map_ids: [100] }])
    assert.deepEqual(maps(grid()), [])
    assert.deepEqual(maps(level(25)), [{ is_full: true, map_ids: [100, 101] }])
    assert.deepEqual(maps(level(26)), [])
    assert.deepEqual(f.state().world.points, points)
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
