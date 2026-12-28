import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { TaskGraphs, nodeConditions } from '../src/tasks.js'
import { enemyDefinition, enemyBaseHpValue } from '../src/enemy-state.js'
import { pushEnemyBattleInfo } from '../src/combat-hp-wire.js'

test('task HP scale selects the created group, has no dungeon fallback and preserves FO3/FO4 identity', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        taskId = 323002,
        nodeId = 17,
        graph = new TaskGraphs(tables).get(taskId),
        data = nodeConditions(graph.nodes.get(nodeId))[0].__type_TaskConditionBaseData.__type_TaskCondEnemiesGroupData
            .enemiesDatas[0],
        groupId = data.__type_TaskEnemiesOverrideData.enemiesGroupId,
        id = ((4n << 56n) | BigInt(data.createNpcId)).toString(),
        state = {
            world: { map_id: data.sceneId },
            tasks: [{ task_id: taskId, nodes: [{ node_id: nodeId }] }],
            storyCampaign: { map_id: data.sceneId, dungeon_id: 10061 },
            combat: { map_id: data.sceneId, runtimeEpoch: 1, entities: {} },
        },
        ordinary = enemyDefinition(tables, state, id),
        raw = enemyBaseHpValue(tables, ordinary)
    assert.equal(groupId, 552)
    assert.equal(
        ordinary.max_hp,
        Math.floor(raw),
        'actual table key2100020 does not match actual group552; no dungeon100x fallback',
    )

    // Positive contract fixture: only this in-memory row gets a legitimate
    // group-keyed scale. The real external table remains untouched because
    // its three current keys do not match the local TaskHelper group IDs.
    const matching = Object.create(tables)
    matching.find = (name, key) =>
        name === 'task' && Number(key) === taskId
            ? { ...tables.find(name, key), difficultIndex: `${groupId}#1#5000#5#20000#201#10000` }
            : tables.find(name, key)
    const scaled = enemyDefinition(matching, state, id),
        expected = Math.floor(Math.fround(raw * Math.fround(2)))
    assert.equal(scaled.max_hp, expected)
    assert.equal(
        enemyDefinition(tables, state, id).max_hp,
        Math.floor(raw),
        'the fixture does not pollute original Tables caches',
    )
    assert.equal(
        enemyDefinition(matching, state, ((3n << 56n) | BigInt(data.createNpcId)).toString()),
        null,
        'an absent world object must not borrow a task actor source',
    )

    const staticId = ((3n << 56n) | BigInt(data.__type_TaskEnemiesOverrideData.worldMapId)).toString(),
        world = enemyDefinition(matching, state, staticId),
        worldRaw = enemyBaseHpValue(matching, world)
    assert.equal(
        world.max_hp,
        Math.floor(Math.fround(worldRaw * Math.fround(100))),
        'a real static group still uses its own dungeon source',
    )
    state.combat.entities[id] = { ...scaled, uuid: id, hp: scaled.max_hp }
    const packets = [],
        c = {
            tables: matching,
            state,
            push(name, value) {
                const e = protocol.byName.get(name)
                packets.push({ name, value: protocol.decode(e.rsp, protocol.encode(e.rsp, value)) })
            },
        }
    pushEnemyBattleInfo(c, { infos: [{ uuid: id, hp: scaled.max_hp, sp: 0, alive_state: 0, reason: 1 }] })
    assert.equal(packets.find((p) => p.name === 'CSProtoObjBattleInfoSync').value.infos[0].hp, expected)
})
