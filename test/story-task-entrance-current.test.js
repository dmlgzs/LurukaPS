import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { ErrorCode } from '../src/error-codes.js'
import { storyCampaignConfig } from '../src/story-campaign.js'
import { currentCampaignTaskTransferPoint } from '../src/world-point-access.js'

test('single-task entrance without stage teleports requires a matching main birth point', () => {
    const tables = new Tables(configuration().tables)
    const dungeon = tables.find('dungeon', 10063)
    const read = () => storyCampaignConfig(tables, dungeon.groupId, dungeon.dungeonGroupOrder)
    const original = read()
    const point = original.scenes[0].point
    const replace = (value) =>
        tables.cache.set(
            'dungeon_task',
            tables
                .get('dungeon_task')
                .map((row) => (row.dungeonId === dungeon.id ? { ...row, taskTeleportIds: value } : row)),
        )
    replace('')
    const result = read()
    assert.deepEqual(result.scenes, original.scenes)
    assert.deepEqual(result.taskPoints, [])
    const state = {
        world: { map_id: point.cityId },
        storyCampaign: {
            status: 2,
            map_id: point.cityId,
            scenes: [point.cityId],
            dungeon_id: dungeon.id,
            task_ids: result.taskIds,
        },
        tasks: [{ task_id: result.taskIds[0], nodes: [{ node_id: 1 }] }],
    }
    assert.equal(currentCampaignTaskTransferPoint(tables, state, point), null)
    const find = tables.find.bind(tables)
    tables.find = (name, id) =>
        name === 'world_borthpos' && id === point.id ? { ...point, mainPoint: 0 } : find(name, id)
    assert.throws(read, { code: ErrorCode.InstanceSceneConfNotExist })
    tables.find = find
    replace('4294967295')
    assert.throws(read, { code: ErrorCode.InstanceSceneConfNotExist })
})
