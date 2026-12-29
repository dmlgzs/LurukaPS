import assert from 'node:assert/strict'
import test from 'node:test'
import { forkCombatJournal, sameHistory } from '../src/damage-journal.js'
import { publishRows } from '../src/dirty-rows.js'
import { settleStoryCampaignScene } from '../src/handlers/story-campaign.js'
import { copyRows, freezeData } from '../src/plain-data.js'
import { queryDraft } from '../src/query-draft.js'
import { requestWatch } from '../src/request-watch.js'
import { canRecoverClearedDungeonNode } from '../src/tasks.js'
import { editWorld, putWorld, removeWorld, worldSource, worldView } from '../src/world-object-draft.js'

const saved = () => {
    const worldObjects = freezeData({
        '1:1': { obj_id: 1, complete: false },
        '1:2': { obj_id: 2, complete: false },
        '1:3': { obj_id: 3, complete: true },
    })
    publishRows(worldObjects)
    return { worldObjects, count: 0 }
}
const touched = (change) => {
    const base = saved(),
        draft = queryDraft(base, true, true)
    change(draft.state)
    return draft.touched(() => true)
}

test('an edited object map is judged by the rows that were opened', () => {
    assert.deepEqual(
        touched(() => {}),
        [],
    )
    assert.deepEqual(
        touched((s) => void editWorld(s, '1:1')),
        [],
        'opened but left as it was',
    )
    assert.deepEqual(
        touched((s) => void putWorld(s, '1:2', { obj_id: 2, complete: false })),
        [],
        'written again with the same data',
    )
    assert.deepEqual(
        touched((s) => {
            putWorld(s, '1:9', { obj_id: 9 })
            removeWorld(s, '1:9')
        }),
        [],
        'added and taken away again',
    )
    for (const change of [
        (s) => void (editWorld(s, '1:1').complete = true),
        (s) => void putWorld(s, '1:9', { obj_id: 9 }),
        (s) => void removeWorld(s, '1:3'),
        (s) => void (s.worldObjects['1:3'].complete = false),
        (s) => void (s.worldObjects = {}),
    ])
        assert.deepEqual(touched(change), [['worldObjects']], String(change))
})

test('an edited object map still knows the published one it came from', () => {
    const base = saved(),
        { state } = queryDraft(base, true, true)
    assert.equal(worldSource(worldView(state)), base.worldObjects)
    editWorld(state, '1:1').complete = true
    const rows = worldView(state)
    assert.notEqual(rows, base.worldObjects)
    assert.equal(worldSource(rows), base.worldObjects)
    assert.equal(rows['1:2'], base.worldObjects['1:2'])
    assert.notEqual(rows['1:1'], base.worldObjects['1:1'])
    assert.equal(base.worldObjects['1:1'].complete, false)
})

test('a copied row dictionary keeps every own key in order', () => {
    const rows = JSON.parse('{"1:2":{"a":1},"__proto__":{"b":2},"1:1":null,"7":3}')
    for (const source of [rows, Object.assign(Object.create(null), rows), Object.create({ inherited: 1 })]) {
        const copy = copyRows(source)
        assert.equal(Object.getPrototypeOf(copy), null)
        assert.deepEqual(Object.keys(copy), Object.keys(source))
        for (const key of Object.keys(source)) assert.equal(copy[key], source[key])
    }
})

test('a running dungeon does not make the task check start over', () => {
    const graph = {
        nodes: new Map([
            [
                3,
                {
                    nodeType: 30,
                    __type_TaskConditionNodeData: {
                        conditionList: [
                            {
                                conditionId: 12017,
                                __type_TaskConditionBaseData: {
                                    __type_TaskCondDungeonData: { dungeonId: 5, isOver: true, count: 1 },
                                },
                            },
                        ],
                    },
                },
            ],
        ]),
    }
    const tables = { find: () => undefined, get: () => [] },
        session = { id: 1, token: 'a' },
        source = { storyCampaign: { dungeon_id: 5, status: 2 }, storyCampaignClears: {}, world: { map_id: 1 } }
    const run = (base) => {
        const { state } = queryDraft(base, false, true)
        let calls = 0
        const value = requestWatch({ tables }, session, base).check('tasks', { id: 1, tables, state }, (c) => {
            calls++
            return canRecoverClearedDungeonNode(tables, graph, { node_id: 3 }, c.state)
        })
        return [calls, value]
    }
    assert.deepEqual(run(source), [1, false])
    assert.deepEqual(run(source), [0, false])
    assert.deepEqual(run({ ...source, storyCampaign: { dungeon_id: 5, status: 3 } }), [1, false])
})

test('a dungeon with nothing to settle is not copied', () => {
    for (const storyCampaign of [undefined, null, { status: 2, map_id: 1, task_ids: [7], completed_scenes: [] }]) {
        const { state, borrowed } = queryDraft({ storyCampaign, world: { map_id: 1 } }, false, true)
        assert.equal(settleStoryCampaignScene({ state }), false)
        if (storyCampaign) assert.ok(borrowed('storyCampaign'))
    }
})

test('hits still waiting to be saved keep their blocks when a chest is saved with them', () => {
    const rows = Object.fromEntries(
        Array.from({ length: 200 }, (_, i) => [String(9007199254740993n + BigInt(i)), { hp: i, snapshot: {} }]),
    )
    const combat = forkCombatJournal({ epoch: 1, breakDamageElements: rows }),
        base = { count: 0, combat }
    assert.ok(sameHistory(combat, combat, 'breakDamageElements'), 'stored in blocks')
    const draft = queryDraft(base, false, true)
    draft.state.combat.epoch = 2
    const next = draft.patched([
        ['combat', 'epoch'],
        ['combat', 'breakDamageElements'],
    ])
    assert.equal(next.combat.epoch, 2)
    assert.equal(combat.epoch, 1)
    assert.ok(sameHistory(combat, next.combat, 'breakDamageElements'), 'neither side was expanded')
    assert.deepEqual(next.combat.breakDamageElements, rows)
    // A list this request did change is still the one that gets saved.
    const other = queryDraft(base, false, true)
    delete other.state.combat.breakDamageElements['9007199254740993']
    const changed = other.patched([['combat', 'breakDamageElements']])
    assert.equal(Object.keys(changed.combat.breakDamageElements).length, 199)
})
