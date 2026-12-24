import test from 'node:test'
import assert from 'node:assert/strict'
import { copyData } from '../src/plain-data.js'

const nothing = Object.create(null)
nothing.a = 1
const values = [
    0,
    -0,
    NaN,
    1n,
    '',
    null,
    undefined,
    true,
    [],
    [undefined],
    new Array(1),
    [1, [2, { a: undefined }]],
    {},
    { a: undefined },
    { a: 1, b: 2 },
    { b: 2, a: 1 },
    { constructor: 1 },
    { toString: undefined },
    nothing,
    { a: 1 },
    { deep: { list: [{ id: '18446744073709551615' }], flag: false } },
    new Map([[1, { a: 1 }]]),
    new Set([1]),
    Buffer.from([1, 2]),
    new Uint8Array([1, 2]),
    new Date(0),
    JSON.parse('{"__proto__":{"a":1}}'),
]

test('plain data copy matches structuredClone and never shares nested values', () => {
    for (const value of values) assert.deepStrictEqual(copyData(value), structuredClone(value))
    assert.equal(Object.is(copyData(-0), -0), true)
    assert.equal(0 in copyData(new Array(1)), false)
    const source = Object.freeze({ list: Object.freeze([Object.freeze({ hp: 1 })]) }),
        copy = copyData(source)
    copy.list[0].hp = 2
    copy.list.push(1)
    assert.equal(source.list[0].hp, 1)
    assert.equal(source.list.length, 1)
    const lazy = {}
    Object.defineProperty(lazy, 'bag', { get: () => ({ n: 1 }), enumerable: true })
    assert.deepEqual(Object.getOwnPropertyDescriptor(copyData(lazy), 'bag').value, { n: 1 })
    for (const value of [() => {}, Symbol('x'), { f() {} }, [Symbol('x')]])
        assert.throws(() => copyData(value), { name: 'DataCloneError' })
})
