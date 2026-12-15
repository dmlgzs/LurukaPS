import test from 'node:test'
import assert from 'node:assert/strict'
import { watchAchievementWrites, checkAchievementWrites } from '../src/achievement-write-sources.js'
import { worldAchievementSources } from '../src/achievement-world-sources.js'
import { acceptAchievementSources, pendingAchievementSources } from '../src/dirty-rows.js'
import { manageWorld, editWorld } from '../src/world-object-draft.js'

test('world dependencies exclude only declared collecting facts and retain mixed or unknown writes', () => {
    const rows = [
        { id: 1, cityId: 100, spawnerId: 10 },
        { id: 2, cityId: 100, spawnerId: 20 },
    ]
    const tables = {
        get: (name) => (name === 'world_collecting' ? [{ spawnerId: '10' }] : []),
        find: (name, id) =>
            name === 'worldmap_100'
                ? rows.find((r) => r.id === id)
                : name === 'world_spawner'
                  ? { id, objectType: id === 10 ? 12 : 22 }
                  : undefined,
    }
    const fallback = new Set(['state-counter', 'all-world-points'])
    assert.deepEqual(worldAchievementSources(tables, '100:1', {}, { complete: true }, fallback), [])
    for (const key of ['100:2', '100:3', undefined])
        assert.equal(worldAchievementSources(tables, key, {}, {}, fallback), fallback)
    assert.equal(worldAchievementSources(tables, '100:1', {}, { expand_data: { dynamic_obj: {} } }, fallback), fallback)
    assert.equal(
        worldAchievementSources(tables, '100:1', {}, { expand_data: { battle_group: {} } }, fallback),
        fallback,
    )
    const state = {
        player: { basic_info: { id: 1 } },
        achievements: { entries: {} },
        worldObjects: Object.freeze({
            '100:1': Object.freeze({ complete: false }),
            '100:2': Object.freeze({ complete: false }),
        }),
    }
    acceptAchievementSources(state, tables, 10, new Map())
    manageWorld(state, structuredClone)
    const finish = watchAchievementWrites(state, undefined, undefined, tables)
    try {
        editWorld(state, '100:1').complete = true
        checkAchievementWrites(state)
        assert.equal(pendingAchievementSources(state, tables, 10, new Map(), true).size, 0)
        const retained = editWorld(state, '100:2')
        checkAchievementWrites(state)
        retained.complete = true
        checkAchievementWrites(state)
        assert(pendingAchievementSources(state, tables, 10, new Map(), true).has('state-counter'))
    } finally {
        finish()
    }
})

test('source notifications record real writes for each dependent consumer and restore their barriers', () => {
    const tables = {},
        state = {
            player: { basic_info: { id: 1 } },
            achievements: { entries: {} },
            home: { level: 1, builds: [], ranches: {} },
        }
    acceptAchievementSources(state, tables, 10, new Map(), new Set())
    const finish = watchAchievementWrites(state)
    try {
        assert.equal(state.home.level, 1)
        checkAchievementWrites(state)
        assert.equal(pendingAchievementSources(state, tables, 10, new Map(), true).size, 0)
        state.home.level = 2
        state.activities = { trial: { score: 1 } }
        checkAchievementWrites(state)
        const dirty = pendingAchievementSources(state, tables, 10, new Map(), true)
        assert(dirty.has('state-counter') && dirty.has('cultivation'))
        assert(!dirty.has('home-state') && !dirty.has('hero-roster'))
        acceptAchievementSources(state, tables, 10, new Map())
        state.home.productionProgress = { completed: 1 }
        checkAchievementWrites(state)
        const consumers = pendingAchievementSources(state, tables, 10, new Map(), true)
        for (const key of ['production', 'production-category', 'cooking-variety']) assert(consumers.has(key))
        assert(!consumers.has('state-counter'))
    } finally {
        finish()
    }
    assert.equal(Object.getOwnPropertyDescriptor(state, 'home').get, undefined)
})
