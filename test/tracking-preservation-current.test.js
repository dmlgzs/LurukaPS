import { test } from 'node:test'
import assert from 'node:assert/strict'
import { queryDraft, isQueryDraft } from '../src/query-draft.js'
import {
    publishRows,
    changedRows,
    readDraftField,
    editStacks,
    observeRows,
    setHistoryRow,
    sealDrawAppend,
    sealSceneRows,
} from '../src/dirty-rows.js'
import { editPet, petDelta } from '../src/roster-draft.js'
import { Store } from '../src/store.js'

function sealed(value) {
    if (value && typeof value === 'object') {
        for (const child of Object.values(value)) sealed(child)
        Object.freeze(value)
    }
    return value
}
function rows(value) {
    sealed(value)
    publishRows(value)
    return value
}
function seed() {
    return {
        player: { basic_info: { id: 1 }, sbag_infos: { items: [{ guid: '2', item_id: 1, num: 1 }] } },
        world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
        pets: [{ guid: '3', name: 'before', data: { value: 1 } }],
        tasks: [{ task_id: 1, client_trace: false }],
        taskTraceChoices: {},
        unknown: { nested: { count: 1 } },
    }
}
test('local projection preserves pet delta without exposing committed rows through retained editors', () => {
    const base = rows([
        { guid: '3', data: { value: 1 } },
        { guid: '4', data: { value: 2 } },
    ])
    const draft = queryDraft({ pets: base }, true, true)
    editPet(draft.state, '3').data.value = 9
    const projected = draft.projection()
    assert.deepEqual([...petDelta(base, projected.pets)], [0])
    assert.equal(base[0].data.value, 1)
    assert.equal(projected.pets[1], base[1])
    // A later unrestricted read still gets a private mutable roster.
    draft.state.pets[1].data.value = 8
    assert.equal(base[1].data.value, 2)
})
test('existing editors preserve all seven tracked collection chains in a local draft', () => {
    const base = {
        storyIds: rows([1]),
        storyWatches: rows({ a: { first_time: 1 } }),
        player: { sbag_infos: sealed({ items: rows([{ guid: '2', num: 1 }]), metadata: { value: 1 } }) },
        gacha: { history: rows([{ item: [] }]), pools: { a: { count: 0 } } },
        achievements: { entries: rows({ a: { value: 1 } }), lastAwardPoint: 0 },
        journey: { targets: rows({ a: { value: 1 } }), traceId: 0 },
        worldObjectAoi: { agents: rows({ a: { active: false } }), generation: 1 },
    }
    const draft = queryDraft(base, true, true),
        state = draft.state
    setHistoryRow(state, 'storyIds', 1, 2)
    setHistoryRow(state, 'storyWatches', 'a', { first_time: 2 })
    editStacks(state, (items, edit) => {
        edit(items[0]).num++
    })
    state.player.sbag_infos.metadata.value = 2
    for (const [root, field] of [
        ['achievements', 'entries'],
        ['journey', 'targets'],
    ]) {
        observeRows(state, root, field, () => {
            state[root][field] = { ...state[root][field], a: { value: 2 } }
            return ['a']
        })
    }
    const gacha = state.gacha,
        history = readDraftField(gacha, 'history')
    gacha.history = [...history, { item: [] }]
    assert.equal(sealDrawAppend(history, gacha.history), true)
    const aoi = readDraftField(state, 'worldObjectAoi')
    state.worldObjectAoi = { ...aoi, agents: sealSceneRows(aoi.agents, { ...aoi.agents, a: { active: true } }, ['a']) }
    const after = draft.projection()
    for (const [before, next, expected] of [
        [base.storyIds, after.storyIds, '1'],
        [base.storyWatches, after.storyWatches, 'a'],
        [base.player.sbag_infos.items, after.player.sbag_infos.items, '0'],
        [base.gacha.history, after.gacha.history, '1'],
        [base.achievements.entries, after.achievements.entries, 'a'],
        [base.journey.targets, after.journey.targets, 'a'],
        [base.worldObjectAoi.agents, after.worldObjectAoi.agents, 'a'],
    ])
        assert.deepEqual([...changedRows(before, next)], [expected])
    assert.equal(base.player.sbag_infos.items[0].num, 1)
    assert.equal(base.player.sbag_infos.metadata.value, 1)
    assert.deepEqual(Object.keys(after.player.sbag_infos), Object.keys(base.player.sbag_infos))
    assert.equal(base.gacha.history.length, 1)
    assert.equal(base.journey.targets.a.value, 1)
})
test('successive deferred local drafts keep null-prototype headers lazy and preserve inventory deltas', () => {
    const base = {
        player: {
            basic_info: { id: 1 },
            sbag_infos: sealed({ items: rows([{ guid: '2', num: 1 }]), metadata: { value: 1 } }),
        },
        gacha: { history: rows([{ item: [] }]), pools: {} },
    }
    const first = queryDraft(base, true, true)
    first.state.player.basic_info.name = 'first'
    const pending = first.projection()
    assert.equal(Object.getPrototypeOf(pending.player), null)
    const runtime = first.projection(true)
    assert.equal(Object.getPrototypeOf(runtime), Object.getPrototypeOf(base))
    assert.equal(Object.getPrototypeOf(runtime.player), Object.getPrototypeOf(base.player))
    const second = queryDraft(pending, true, true)
    second.state.player.basic_info.name = 'second'
    assert.equal(typeof Object.getOwnPropertyDescriptor(second.state.player, 'sbag_infos').get, 'function')
    editStacks(second.state, (items, edit) => {
        edit(items[0]).num++
    })
    const next = second.projection()
    assert.deepEqual([...changedRows(base.player.sbag_infos.items, next.player.sbag_infos.items)], ['0'])
    assert.equal(base.player.sbag_infos.items[0].num, 1)
    assert.equal(pending.player.sbag_infos.items[0].num, 1)
    const third = queryDraft(next, true, true)
    editStacks(third.state, (items, edit) => {
        edit(items[0]).num++
    })
    const last = third.projection()
    assert.deepEqual([...changedRows(base.player.sbag_infos.items, last.player.sbag_infos.items)], ['0'])
    assert.equal(last.player.sbag_infos.items[0].num, 3)
    assert.equal(next.player.sbag_infos.items[0].num, 2)
})
test('runtime projection keeps own __proto__ data without changing header prototypes', () => {
    const base = { player: { basic_info: { id: 1 } } }
    Object.defineProperty(base, '__proto__', {
        value: { sample: 1 },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    const projected = queryDraft(base, true, true).projection(true)
    assert.equal(Object.getPrototypeOf(projected), Object.prototype)
    assert.equal(Object.hasOwn(projected, '__proto__'), true)
    assert.deepEqual(projected.__proto__, { sample: 1 })
    assert.deepEqual(Object.keys(projected), Object.keys(base))
    assert.equal({}.sample, undefined)
})
test('local deferred metadata retains acknowledged prefix and rejects failed callback or durable commit', () => {
    const store = new Store(':memory:', { layoutVersion: 5 })
    const options = { defer: true, local: true, managedRows: true, logDeferred: true }
    try {
        store.login('tracking', seed)
        const revision = store.load(1).revision
        store.transact(
            1,
            9857,
            (state) => {
                assert.equal(isQueryDraft(state), true)
                state.tasks[0].client_trace = true
                state.taskTraceChoices['1:0'] = true
            },
            options,
        )
        assert.equal(store.playerById.get(1).revision, revision)
        assert.equal(store.load(1).state.tasks[0].client_trace, true)
        assert.throws(
            () =>
                store.transact(
                    1,
                    9857,
                    (state) => {
                        state.tasks[0].client_trace = false
                        state.unknown.nested.count = 9
                        throw Error('encode failed')
                    },
                    options,
                ),
            /encode failed/,
        )
        assert.equal(store.load(1).state.tasks[0].client_trace, true)
        assert.equal(store.load(1).state.unknown.nested.count, 1)
        store.db.exec(
            "CREATE TEMP TRIGGER reject_metadata BEFORE INSERT ON request_log BEGIN SELECT RAISE(ABORT,'save failed'); END",
        )
        assert.throws(
            () =>
                store.transact(
                    1,
                    9857,
                    (state) => {
                        state.taskTraceChoices['1:0'] = false
                    },
                    { ...options, persistWhen: () => true },
                ),
            /save failed/,
        )
        assert.equal(store.load(1).state.taskTraceChoices['1:0'], true)
        assert.equal(store.playerById.get(1).revision, revision)
        store.db.exec('DROP TRIGGER reject_metadata')
        store.flushPending()
        assert.equal(store.playerById.get(1).revision, revision + 1)
        assert.equal(store.load(1).state.taskTraceChoices['1:0'], true)
        assert.equal(store.db.prepare('SELECT count(*) FROM request_log WHERE message_id=9857').pluck().get(), 1)
    } finally {
        store.close()
    }
})
