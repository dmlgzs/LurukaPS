import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { configTime } from '../src/time-definitions.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { recordBattlePassAbyssStars, battlePassTaskSnapshot } from '../src/battle-pass-tasks.js'

test('13124 accumulates earned best increases across rotations in one pass', () => {
    const tables = new Tables(configuration().tables)
    const [first, next] = tables.get('abbys_time')
    const id = 1001403
    tables.cache.set('battle_pass_task', [
        { id, teamId: 10013, type: 3, param: 9, condition: '13124|3|9', exp: '10#50#1000' },
    ])
    let now = configTime(first.startTime) + 60
    const state = {}
    prepareBattlePass(tables, state, now)
    const earn = (previous, stars) => recordBattlePassAbyssStars(tables, state, 3, previous, stars, now)
    const current = () => battlePassTaskSnapshot(tables, state, now).forever_task.find((row) => row.task_id === id)
    assert.equal(earn(0, 1), true)
    assert.equal(earn(1, 3), true)
    assert.equal(earn(3, 2), false)
    assert.equal(current().curr_count, 3)
    now = configTime(next.startTime) + 60
    assert.equal(earn(3, 3), false)
    assert.equal(current().curr_count, 3)
    assert.equal(earn(0, 3), true)
    assert.equal(earn(0, 3), true)
    assert.equal(current().curr_count, 9)
    assert.equal(current().state, 1)
    assert.equal(earn(0, 1), false)
})
