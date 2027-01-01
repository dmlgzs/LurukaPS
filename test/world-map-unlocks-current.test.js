import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { modelCommand } from './pet-model-fixture.js'
import { worldMapUnlocked } from '../src/world-map-unlocks.js'
import { worldSearchVisible } from '../src/world-search-visible.js'
import { worldCondition } from '../src/handlers/world-objects.js'
import { observeMapUnlockExploration } from '../src/exploration-progress.js'

test('2554 grants exploration once on natural unlock even with a GM visibility override', (t) => {
    const id = 280001101
    const f = achievementFixture('map-unlock-exploration', ':memory:', {
        prepareTables(tables) {
            tables.cache.set('common_condition', [
                ...tables.get('common_condition'),
                { id: 2554, name: 'WorldMapUnlock' },
            ])
            tables.cache.set('explore', [
                ...tables.get('explore'),
                { id, regionid: 101, areaid: 101001, condition: '2554|101|1', exploreType: 1, exploreexp: 70 },
            ])
        },
    })
    t.after(() => f.store.close())
    const goal = () => f.state().exploration.mission_info.find((row) => row.exploration_id === id)
    f.store.transact(f.session.id, 0, (state) => {
        state.world.unlockAllMaps = true
    })
    const level = (n) => f.call('GMCommand', modelCommand('level', [n]))
    level(24)
    assert.equal(goal(), undefined)
    const frames = level(25)
    const deltas = frames
        .filter((p) => p.id === 9125)
        .map((p) => f.protocol.decode(f.protocol.byId.get(9125).rsp, p.payload))
    const delta = deltas.find((d) => d.mission_info.some((r) => r.exploration_id === id))
    assert.equal(delta.map_info.find((r) => r.map_id === 101).exp, 70)
    assert.equal(goal().num, 1)
    level(26)
    assert.equal(observeMapUnlockExploration(f.tables, f.state(), 1800000001), null)
    assert.equal(f.state().exploration.map_info.find((r) => r.map_id === 101).exp, 70)
})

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

test('2525 world objects follow scene-local playable completion before and after 9404', (t) => {
    const f = achievementFixture('world-playable-visibility')
    t.after(() => f.store.close())
    const { tables } = f
    const row = { cityId: 100, appearCond: '2525#10146#1' }
    const visible = (state) => worldSearchVisible(row, undefined, state, { tables })
    f.store.transact(f.session.id, 0, (state) => {
        state.world.map_id = 100
        state.playableRuns = {
            10146: { play_id: 10146, map_id: 100, status: 2, finish_step: 10, sub_datas: [], time: 1800000000 },
        }
    })
    const before = structuredClone(f.state())
    assert.equal(visible(before), true)
    before.playableRuns[10146].status = 1
    assert.equal(visible(before), false)
    f.call('PlayableFinish', { playId: 10146, score: 0 })
    const saved = f.state()
    assert.equal(visible(saved), true)
    assert.equal(worldSearchVisible({ ...row, cityId: 101 }, undefined, saved, { tables }), false)
    assert.equal(worldSearchVisible({ cityId: 100, disappearCond: '2525#10146' }, undefined, saved, { tables }), false)
    assert.equal(worldCondition('2525#4294967295#1', saved, tables), false)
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
