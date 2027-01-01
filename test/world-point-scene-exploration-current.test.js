import test from 'node:test'
import assert from 'node:assert/strict'
import { naturalPointFixture, pointSource } from './world-point-activation-current-fixture.js'
import { observeWorldPointExploration, restoreCapturedWorldPoints } from '../src/world-point-exploration.js'
import { savedWorldObjectSnapshot } from '../src/saved-world-objects.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'

test('point receipt stays in its scene while exploration credits the configured parent region once', () => {
    const tables = new Tables(configuration().tables)
    const goal = { ...tables.find('explore', 100001101), regionid: 101, exploreexp: 15 }
    tables.cache.set('explore', [goal])
    tables.cache.set('area', [{ sceneId: 100, worldAreaId: goal.areaid, mainSceneId: 101 }])
    const state = {
        world: { points: [tables.find('worldmap_100', 200129).expandId] },
        worldObjects: { '100:200129': { obj_id: 200129, active: true, complete: true, claims: { complete: true } } },
        exploration: { map_info: [], mission_info: [] },
    }
    observeWorldPointExploration(tables, state, 1800000000)
    assert.deepEqual(
        state.exploration.map_info.map((r) => [r.map_id, r.exp]),
        [[101, 15]],
    )
    assert.equal(observeWorldPointExploration(tables, state, 1800000001), null)
})

test('capture needs both point unlock and per-object mission credit, then publishes active scene objects without rewards', () => {
    const tables = new Tables(configuration().tables)
    const state = {
        world: { map_id: 100, points: [10050, 1001453, 10051] },
        exploration: {
            map_info: [{ map_id: 100, lv: 1, exp: 355, time: 0, rewards: [1] }],
            mission_info: [100004101, 100004601, 100003101].map((exploration_id) => ({
                exploration_id,
                num: 1,
                complete: false,
            })),
        },
    }
    const original = structuredClone(state.exploration)
    restoreCapturedWorldPoints(tables, state)
    const snapshot = savedWorldObjectSnapshot(tables, state, 100)
    assert.deepEqual(
        snapshot.map((o) => o.obj_id).sort((a, b) => a - b),
        [200128, 201037],
    )
    assert(snapshot.every((o) => o.active && o.complete && !o.claims))
    assert.equal(state.worldObjects['100:200129'], undefined, '9105 alone cannot activate a scene object')
    assert.equal(state.worldObjects['100:200131'], undefined, '9125 alone cannot grant a point')
    assert.equal(observeWorldPointExploration(tables, state, 1800000000), null)
    assert.deepEqual(state.exploration, original)
    assert.deepEqual(state.world.points, [10050, 1001453, 10051])
    state.worldObjects['100:200128'].active = false
    restoreCapturedWorldPoints(tables, state)
    assert.equal(state.worldObjects['100:200128'].active, false)
})

test('9125 already credited transfer counts with complete=false do not award exploration twice', () => {
    // Long UID sample 20261215214826 line 93, limited to its four primary
    // points and two secondary points on map 100.
    const tables = new Tables(configuration().tables)
    const ids = [100001101, 100003601, 100003101, 100004101, 100004601, 100002101]
    const state = {
        world: { points: [] },
        worldObjects: {},
        exploration: {
            map_info: [{ map_id: 100, lv: 1, exp: 355, time: 0, rewards: [1] }],
            mission_info: ids.map((exploration_id) => ({ exploration_id, num: 1, complete: false })),
        },
    }
    for (const id of ids) {
        const [, , map, objectId] = tables.find('explore', id).condition.split('|').map(Number)
        const row = tables.find('worldmap_' + map, objectId)
        state.world.points.push(row.expandId)
        state.worldObjects[map + ':' + objectId] = {
            obj_id: objectId,
            active: true,
            complete: true,
            claims: { complete: true },
        }
    }
    const before = structuredClone(state)
    assert.equal(observeWorldPointExploration(tables, state, 1800000000), null)
    assert.deepEqual(state, before)
})

test('natural main and secondary point interactions publish9103 scene state plus one-time table experience and recover old receipts on login', () => {
    const f = naturalPointFixture('scene-exploration')
    try {
        const main = pointSource(f.tables),
            secondary = pointSource(f.tables, 201037)
        const cache = new Map()
        const consume = (packets) => {
            // Actual native MapService/ServerMap source consumes9103, while
            // DropItemManager consumes9133 only for reward presentation.
            for (const packet of packets.filter((p) => p.id === 9103))
                for (const obj of f.decode([packet], 9103).map_info?.objs ?? []) cache.set(obj.obj_id, obj)
        }
        const first = f.call('WorldObjInteract', main.request)
        consume(first)
        assert.equal(cache.get(main.row.id)?.complete, true)
        assert.equal(cache.get(main.row.id)?.active, true)
        assert(first.findIndex((p) => p.id === 9103) < first.findIndex((p) => p.id === 9133))
        const progress = f.decode(first, 9125)
        assert.deepEqual(progress.mission_info, [{ exploration_id: 100004101, num: 1, complete: true }])
        assert.equal(progress.map_info[0].lv, 0)
        assert.equal(progress.map_info[0].exp, 70)
        assert.equal(progress.login, false)
        assert(!f.call('WorldObjInteract', main.request).some((p) => p.id === 9125))
        f.move(secondary)
        consume(f.call('WorldObjInteract', secondary.request))
        assert.equal(cache.get(secondary.row.id)?.complete, true)
        assert.equal(f.state().exploration.map_info.find((m) => m.map_id === 100).exp, 85)
        const threshold = structuredClone(f.state())
        threshold.exploration = { map_info: [{ map_id: 100, lv: 0, exp: 540, rewards: [] }], mission_info: [] }
        const gained = observeWorldPointExploration(f.tables, threshold, 1800000000)
        assert.equal(gained.map_info[0].lv, 1)
        assert.equal(gained.map_info[0].exp, 75, '550 from current explore_map_reward, not old40/70 thresholds')
        assert.equal(observeWorldPointExploration(f.tables, threshold, 1800000001), null)
        // Old server checkpoint contains true interaction receipts but no
        // exploration production or explicit active field. Do not edit live DB.
        f.edit((state) => {
            delete state.worldObjects['100:200128'].active
            delete state.worldObjects['100:201037'].active
            state.exploration = { map_info: [], mission_info: [] }
            state.world.points.push(10051) // administrative unlock without interaction is not exploration.
        })
        const restored = f.login({})
        const full = f.decode(restored, 9125)
        assert.equal(full.login, true)
        assert.equal(full.map_info.find((m) => m.map_id === 100).exp, 85)
        assert.equal(full.mission_info.length, 2)
        assert.equal(f.state().worldObjects['100:200128'].active, true)
        assert.equal(f.state().worldObjects['100:201037'].active, true)
        const hidden = structuredClone(f.state())
        hidden.worldObjects['100:200128'].active = false
        delete hidden.worldObjects['100:201037'].active
        delete hidden.worldObjects['100:201037'].claims.complete
        assert.equal(observeWorldPointExploration(f.tables, hidden, 1800000002), null)
        assert.equal(hidden.worldObjects['100:200128'].active, false)
        assert.equal(hidden.worldObjects['100:201037'].active, undefined)
        f.login({})
        assert.equal(f.state().exploration.map_info.find((m) => m.map_id === 100).exp, 85)
    } finally {
        f.store.close()
    }
})
