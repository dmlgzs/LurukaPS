import test from 'node:test'
import assert from 'node:assert/strict'
import { configTime, shopTimeDefinitions } from '../src/time-definitions.js'

test('shared time IDs derive from shop/goods dates without reading the removed static calendar', () => {
    const reads = [],
        startTime = '20261217-040000',
        endTime = '20270107-035959'
    const tables = {
        get(name) {
            reads.push(name)
            if (name === 'common_timelimit') throw Error('removed calendar must not be read')
            if (name === 'shop') return [{ timelimit: 710, startTime, endTime }]
            if (name === 'goods') return [{ timelimit: 710, startTime, endTime }, { timelimit: 711 }]
            throw Error('unexpected table ' + name)
        },
    }
    assert.deepEqual(
        [...shopTimeDefinitions(tables)],
        [{ time_id: 710, start_time: String(configTime(startTime)), end_time: String(configTime(endTime)) }],
    )
    assert.deepEqual([...new Set(reads)].sort(), ['goods', 'shop'])
})
