import test from 'node:test'
import assert from 'node:assert/strict'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'

test('fixed spawn reuse follows activation, actor level, live pack overrides and report boundaries', () => {
    const f = hitSpFixture('fixed-spawn-cache')
    try {
        f.hit()
        const state = f.state(),
            id = f.targets[0],
            cache = new Map(),
            get = () => enemyDefinition(f.tables, state, id, cache),
            initial = get()
        assert.equal(get(), initial)
        state.combat.enemyActivations = structuredClone(state.combat.enemyActivations)
        const refreshed = get()
        assert.notEqual(refreshed, initial)
        state.combat.entities[id].level = initial.level + 1
        assert.equal(get().level, initial.level + 1)
        const mapKey = state.world.map_id + ':' + initial.object_id
        state.worldObjects ??= {}
        state.worldObjects[mapKey] = { expand_data: { battle_group: { monsters: [{ enemy_pack: 0x7fffffff }] } } }
        assert.equal(get(), null)
        delete state.worldObjects[mapKey]
        assert.deepEqual(get(), enemyDefinition(f.tables, state, id))
        assert.notEqual(get(), enemyDefinition(f.tables, state, id, new Map()))
        const before = get()
        state.combat.runtimeEpoch++
        assert.notEqual(get(), before)
        const sameEpoch = get()
        state.combat = { ...state.combat }
        assert.notEqual(get(), sameEpoch)
        assert.deepEqual(get(), enemyDefinition(f.tables, state, id))
    } finally {
        f.close()
    }
})
