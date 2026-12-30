import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { combatEnemyRoot } from '../src/combat-enemy-lifecycle.js'
import { playableEnemyScope } from '../src/playable-enemy-attempts.js'
import { combatState } from '../src/combat-state.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)

function fixture(name) {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (method, data = {}) => {
        const entry = protocol.byName.get('CSProto' + method)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
    }
    call('EnterGame', { open_id: name })
    call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    const graph = new TaskGraphs(tables).get(216007)
    store.transact(session.id, 0, (state) => {
        state.world.map_id = 100
        state.taskEpochs[216007] = 1
        state.tasks = [
            {
                task_id: 216007,
                nodes: [{ ...makeNode(graph, 30, state), client_before: true }],
                finish_nodes: [1, 3, 4, 5, 6, 7, 8],
                reward_nodes: [],
                client_trace: true,
            },
        ]
    })
    return {
        store,
        session,
        call,
        state: () => store.load(session.id).state,
        close: () => store.close(),
    }
}

function roster(state) {
    const entry = state.playableEnemies['100:0:62062']
    assert(entry?.entities?.length)
    return entry
}

test('restarting interrupted escort 62062 renews engaged enemy attempt and activation scope', () => {
    const f = fixture('escort-restart-engaged')
    try {
        f.call('WorldObjEnemyInfo', { play_id: 62062, obj_id: 0 })
        const first = roster(f.state())
        assert.equal(first.attempt, undefined)
        f.call('PlayableStart', { u32: 62062 })
        assert.equal(roster(f.state()).attempt, undefined)
        const wave = first.entities.filter((row) => row.index === 2)
        assert.equal(wave.length, 2)
        f.store.transact(f.session.id, 0, (state) => {
            combatState(state, 1800000000)
            const entry = roster(state),
                key = '100:0:62062',
                root = combatEnemyRoot(wave[0].uuid)
            state.combat.enemyActivations ??= {}
            state.combat.breakValues ??= {}
            state.combat.enemyActivations[root] = {
                scopeKey: playableEnemyScope(key, wave[0], entry),
                packIds: wave.map((row) => row.config_id),
                active: true,
                generation: 77,
                activatedAtMs: '1800000000000',
                sourceKind: 'playable',
            }
            state.combat.breakValues[wave[0].uuid] = { val: 2882, max_val: 3000, updated_at: 1800000000 }
        })
        const engagedScope = f.state().combat.enemyActivations[combatEnemyRoot(wave[0].uuid)].scopeKey
        f.call('PlayableCancel', { playId: 62062 })
        assert.equal(f.state().playableRuns[62062], undefined)
        assert.equal(roster(f.state()).attempt, 1)
        f.call('WorldObjEnemyInfo', { play_id: 62062, obj_id: 0 })
        f.call('PlayableStart', { u32: 62062 })
        const restarted = roster(f.state())
        assert.equal(restarted.attempt, 3)
        assert.deepEqual(
            restarted.entities.map((row) => row.uuid),
            first.entities.map((row) => row.uuid),
        )
        const next = f.state().combat.enemyActivations[combatEnemyRoot(wave[0].uuid)]
        assert.notEqual(next.scopeKey, engagedScope)
        assert.equal(next.scopeKey, playableEnemyScope('100:0:62062', restarted.entities.find((row) => row.index === 2), restarted))
        assert.equal(f.state().playableRuns[62062].finish_step, 0)
        assert.equal(f.state().playableRuns[62062].status, 1)
    } finally {
        f.close()
    }
})

test('first escort start leaves an untouched 62062 roster on its original attempt', () => {
    const f = fixture('escort-restart-untouched')
    try {
        f.call('WorldObjEnemyInfo', { play_id: 62062, obj_id: 0 })
        const before = structuredClone(roster(f.state()))
        f.call('PlayableStart', { u32: 62062 })
        assert.deepEqual(roster(f.state()), before)
        f.call('PlayableStart', { u32: 62062 })
        assert.deepEqual(roster(f.state()), before)
    } finally {
        f.close()
    }
})
