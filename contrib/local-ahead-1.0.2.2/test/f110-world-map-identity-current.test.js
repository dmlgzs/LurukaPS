import test from 'node:test'
import assert from 'node:assert/strict'
import { Tables } from '../src/player.js'
import {
    areaContains,
    belongingAreaId,
    multiPlayerCityAreaId,
    repairSavedSceneArea,
    sceneAreaId,
} from '../src/world-area-id.js'
import { configuration } from '../src/config.js'

const tables = new Tables(configuration().tables)
const homeId = Number(tables.get('game').find((row) => row.title === 'HOME_ID')?.value)

test('a saved sub-area is repaired to the client belonging area', () => {
    // 新芽山谷 (100) has no multi-player city area; 100004 is a POI polygon
    // that does not contain the saved position at all.
    const point = tables.find('world_borthpos', 1001423)
    assert(point)
    const placed = tables.position(point)
    assert.equal(placed.map_id, 100)
    assert.equal(placed.area_id, 0)
    const state = { world: { map_id: 100, area_id: 100004, pos: { ...placed.pos } } }
    assert.equal(repairSavedSceneArea(tables, state), true)
    // map_info.area_id carries the client's multi-player city identity; the
    // valley has none, so the stale invented value becomes 0.
    assert.equal(state.world.area_id, 0)
    // Idempotent: a second login changes nothing.
    assert.equal(repairSavedSceneArea(tables, state), false)
})

test('a real multi-player city keeps its client area identity', () => {
    const point = tables.get('world_borthpos').find((row) => row.cityId === 200)
    assert(point)
    const placed = tables.position(point)
    assert.equal(placed.map_id, 200)
    assert.equal(placed.area_id, 200000)
    // Already contained by its polygon: the login repair must not touch it.
    const state = { world: { map_id: 200, area_id: 200000, pos: { ...placed.pos } } }
    assert.equal(repairSavedSceneArea(tables, state), false)
})

test('every birth point area is zero or a real multi-player city area of its scene', () => {
    let checked = 0
    for (const point of tables.get('world_borthpos')) {
        const values = String(point.borthPoint).split('|')
        // Some rows in the current client export do not carry a usable
        // borthPoint (e.g. 26304); position() rejects them explicitly.
        if (values.length !== 6 || values.some((text) => !Number.isFinite(Number(text)))) continue
        checked++
        const placed = tables.position(point)
        if (!placed.area_id) continue
        const area = tables.find('world_area', placed.area_id)
        assert(area, `birth ${point.id} area ${placed.area_id} is not a world_area`)
        assert.equal(area.sceneId, placed.map_id, `birth ${point.id} area scene`)
        if (placed.map_id !== homeId) assert.equal(area.isMultiPlayerCity, 1, `birth ${point.id}`)
    }
    assert(checked > 1000)
})

test('home keeps its own area identity', () => {
    const point = tables.get('world_borthpos').find((row) => row.cityId === homeId && Number(row.mainPoint) === 1)
    assert(point)
    const placed = tables.position(point)
    assert.equal(placed.map_id, homeId)
    assert.equal(tables.find('world_area', placed.area_id)?.sceneId, homeId)
})

test('the smallest containing area wins, like CalculateBelongArea', () => {
    // 101005 is a multi-player city sub-area nested inside 101001.
    let sample
    for (const point of tables.get('world_borthpos').filter((row) => row.cityId === 101)) {
        const pos = tables.position(point).pos
        if (multiPlayerCityAreaId(tables, 101, pos) === 101005) {
            sample = pos
            break
        }
    }
    if (!sample) return // current export has no birth point inside 101005
    assert.equal(belongingAreaId(tables, 101, sample), 101005)
    assert.equal(sceneAreaId(tables, 101, 101001, sample), 101005)
})

test('reverse: a non multi-player area can never become the wire map area', () => {
    // 100004 is a real sub-area but has no map background and is not a
    // multi-player city: the client would enter MultiPlayerCityMgr with it.
    assert.equal(tables.find('world_area', 100004).isMultiPlayerCity, 0)
    assert.equal(sceneAreaId(tables, 100, 100004, { x: -16952, y: 17306, z: -78658 }), 0)
    // A fabricated area id is not trusted either: the position decides.
    assert.equal(sceneAreaId(tables, 200, 999999, { x: 0, y: 0, z: 0 }), 200000)
    assert.equal(sceneAreaId(tables, 200, 200000, { x: 999900, y: 0, z: 999900 }), 0)
})

test('leaving a multi-player city clears the client map identity (no residue)', () => {
    // MultiPlayerCityMgr.ChangeMultiCityState receives isIn = areaId != 0.
    // Visiting 夏露露村 (200000) and then entering 新芽山谷 must go true -> false,
    // otherwise the old area stays active on the valley map.
    const inCity = sceneAreaId(tables, 200, 200000, { x: 0, y: 0, z: 0 })
    const inValley = sceneAreaId(tables, 100, 100004, { x: -16952, y: 17306, z: -78658 })
    assert.equal(inCity, 200000)
    assert.equal(inValley, 0)
})

test('reverse: the old hardcoded scene area is detected as stale', () => {
    const point = tables.find('world_borthpos', 10001)
    assert(point)
    const pos = tables.position(point).pos
    const state = { world: { map_id: 100, area_id: 100004, pos } }
    assert.equal(areaContains(tables.find('world_area', 100004), pos), false)
    assert.equal(repairSavedSceneArea(tables, state), true)
    assert.notEqual(state.world.area_id, 100004)
})
