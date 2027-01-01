import test from 'node:test'
import assert from 'node:assert/strict'
import { activeBattlePass } from '../src/battle-pass.js'
import { configTime } from '../src/time-definitions.js'

test('battle pass offline extension never shadows the next scheduled season', () => {
    const first = { id: 1001, startTime: '20261030-040000', endTime: '20270105-035959', rewardId: 1001 }
    const second = { id: 1002, startTime: '20270105-040000', endTime: '20270216-035959', rewardId: 1002 }
    const source = (...rows) => ({
        get: (name) =>
            ({
                mall_game: [{ title: 'BATTLE_PASS_INITIAL_LEVEL', value: '1' }],
                battle_pass: rows,
                battle_pass_reward: rows.map((r) => ({ teamId: r.rewardId, level: 1 })),
            })[name],
    })
    const tables = source(second, first),
        start = configTime(second.startTime)
    assert.equal(activeBattlePass(tables, start - 1).row.id, 1001)
    assert.equal(activeBattlePass(tables, start).row.id, 1002)
    assert.equal(activeBattlePass(tables, configTime(second.endTime) + 1).row.id, 1002)
    assert.equal(activeBattlePass(source(first), start).row.id, 1001)
    assert.throws(() => activeBattlePass(source({ ...first, endTime: second.startTime }, second), start), /Ambiguous/)
})
