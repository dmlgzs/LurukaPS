import test from 'node:test'
import assert from 'node:assert/strict'
import { parseAchievementExpression } from '../src/achievement-expression.js'
import {
    compileConditionExpression,
    evaluateConditionExpression,
    conditionProjection,
    projectConditionExpression,
} from '../src/condition-expression.js'
import { ErrorCode } from '../src/error-codes.js'

test('condition programs preserve precedence and thresholds and never admit unknown OR leaves', () => {
    const source = (tokens) => ([1, 2, 3].includes(tokens[0]) ? { target: tokens.at(-1) } : null),
        ast = parseAchievementExpression('1#7#5||2#9#1&&3#8#1'),
        program = compileConditionExpression(ast, source),
        values = new Map([
            [1, 4],
            [2, 1],
            [3, 0],
        ]),
        read = (leaf) => values.get(leaf.tokens[0])
    assert.equal(evaluateConditionExpression(program, read).complete, false)
    values.set(1, 5)
    assert.equal(evaluateConditionExpression(program, read).complete, true)
    const grouped = compileConditionExpression(parseAchievementExpression('(1#7#5||2#9#1)&&3#8#1'), source)
    assert.equal(evaluateConditionExpression(grouped, read).complete, false)
    assert.equal(compileConditionExpression(parseAchievementExpression('1#7#5||99#1'), source), null)
    const unknown = (leaf) => (leaf.tokens[0] === 3 ? null : read(leaf))
    assert.equal(evaluateConditionExpression(program, unknown).complete, true, 'a known true OR branch is sufficient')
    assert.equal(
        evaluateConditionExpression(grouped, unknown).complete,
        null,
        'an essential unknown is not false or true',
    )
    assert.throws(() => evaluateConditionExpression(program, () => -1), { code: ErrorCode.GameConfig })
    const alternative = compileConditionExpression(parseAchievementExpression('1#7#5||1#8#5'), source)
    alternative.target = 5
    alternative.projection = conditionProjection(alternative, 5)
    const result = projectConditionExpression(
        alternative,
        evaluateConditionExpression(alternative, (leaf) => (leaf.tokens[1] === 7 ? 3 : 2)),
    )
    assert.equal(result.value, 3, 'OR counts are not added together')
    assert.equal(result.complete, false)
})
