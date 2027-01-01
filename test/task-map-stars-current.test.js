import test from 'node:test'
import assert from 'node:assert/strict'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { conditionValue } from '../src/tasks.js'
import { guidedConditionValue } from '../src/guided-conditions.js'
import { recordPlayableCompletion } from '../src/playable-completion-progress.js'

test('task map unlock follows the configured scene instead of the current map or a point', () => {
    const tables = new Tables(configuration().tables)
    const condition = {
        conditionId: 2554,
        __type_TaskConditionBaseData: { __type_TaskCondMapUnlockData: { mapId: 101, count: 1 } },
    }
    const state = { world: { map_id: 101, points: [10101] }, player: { basic_info: { lv: 24 } } }
    assert.equal(conditionValue(condition, state, { tables }), 0)
    state.player.basic_info.lv = 25
    assert.equal(conditionValue(condition, state, { tables }), 1)
})

test('guided playable star condition counts a qualified best result once', () => {
    const tables = new Tables(configuration().tables)
    const play = { id: 30550, type: 62, playScore: '1|2|3' }
    tables.cache.set('playable', [play])
    tables.cache.set('playable_type', [{ id: 62 }])
    const state = { world: { map_id: 204 } }
    const value = () => guidedConditionValue(4020016, state, { tables }, { condition: '15030|62|3', param: 1 })
    const finish = (score) =>
        recordPlayableCompletion(tables, state, play, { map_id: 204, play_id: play.id, score, finished_at: 1800000000 })
    assert.equal(value(), 0)
    finish(2)
    assert.equal(value(), 0)
    finish(3)
    assert.equal(value(), 1)
    finish(1)
    assert.equal(value(), 1)
})
