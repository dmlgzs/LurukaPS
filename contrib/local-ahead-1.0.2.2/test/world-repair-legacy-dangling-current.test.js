import test from 'node:test'
import assert from 'node:assert/strict'
import { repairSavedWorldRepairs } from '../src/world-repairs.js'

// 1.0 client data: common_world_repair 10116.worldmapId=902726, but worldmap_100
// has no object 902726. A saved receipt must not abort the login migration.
function fakeTables(overrides = {}) {
    const rows = {
        common_world_repair: [
            { id: 1, cityId: 100, worldmapId: 10 },
            { id: 10116, cityId: 100, worldmapId: 902726 },
        ],
        worldmap_100: [{ id: 10, cityId: 100, spawnerId: 1, fsm: 0, position: '0|0|0' }],
        world_spawner: [{ id: 1, spawnerReborn: '', fsm: 0 }],
        ...overrides,
    }
    return {
        get: (name) => rows[name] ?? [],
        find: (name, id) => (rows[name] ?? []).find((row) => row.id === id),
    }
}

test('saved repair receipt for a current-map object that no longer exists is retired with a diagnostic', () => {
    const state = { worldObjects: { '100:902726': { claims: { repair: { id: 10116, time: 1 } } } } }
    assert.doesNotThrow(() => repairSavedWorldRepairs(fakeTables(), state))
    assert.equal(state.compatibilityDiagnostics.worldRepairs['100:902726'].reason, 'unavailableCurrentObject')
    assert.equal(state.compatibilityDiagnostics.worldRepairs['100:902726'].repairId, 10116)
    assert.equal(state.worldObjects['100:902726'].complete, undefined)
})

test('saved repair receipt whose current object exists still applies visuals', () => {
    const state = { worldObjects: { '100:10': { claims: { repair: { id: 1, time: 1 } } } } }
    repairSavedWorldRepairs(fakeTables(), state)
    assert.equal(state.worldObjects['100:10'].active, true)
    assert.equal(state.worldObjects['100:10'].complete, true)
    assert.equal(state.worldObjects['100:10'].state_data.step, 1)
    assert.equal(state.compatibilityDiagnostics, undefined)
})
