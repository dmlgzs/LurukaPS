import test from 'node:test'
import assert from 'node:assert/strict'
import { observeServerBreakElement } from '../src/combat-break.js'

const target = ((3n << 56n) | 42n).toString(),
    context = (map = {}) => ({
        now: 10,
        combatSessionId: 'damage-journal-copy-test',
        state: { combat: { breakDamageElements: map } },
    }),
    add = (c, id) =>
        observeServerBreakElement(c, {
            op: 1,
            uniqueId: id,
            tar_id: target,
            buff: {
                cfg_id: 108001062,
                attacker_id: '1',
                source_id: '1',
                source_behavior_id: '9871545470',
                from_params: 10800112,
            },
        }),
    free = (c, id) => observeServerBreakElement(c, { op: 2, uniqueId: id, tar_id: target })

test('damage journal detaches once per request and preserves base rows, replacement maps and fresh drafts', () => {
    const base = { '9007199254740993': { config_id: 108001062, target, snapshot: {} } },
        original = structuredClone(base),
        c = context(base)
    add(c, '9007199254740994')
    const draft = c.state.combat.breakDamageElements
    assert.notEqual(draft, base)
    add(c, '9007199254740995')
    free(c, '9007199254740993')
    assert.equal(c.state.combat.breakDamageElements, draft, 'later rows reuse this private request map')
    assert.equal(draft['9007199254740993'].ended_at, 10)
    assert.deepEqual(base, original, 'rollback can retain the untouched committed map and rows')
    const next = context(draft)
    next.now = 11
    free(next, '9007199254740994')
    assert.notEqual(next.state.combat.breakDamageElements, draft)
    assert.equal(draft['9007199254740994'].ended_at, undefined)
    assert.equal(next.state.combat.breakDamageElements['9007199254740994'].ended_at, 11)
    c.state.combat = { breakDamageElements: base }
    free(c, '9007199254740993')
    assert.notEqual(c.state.combat.breakDamageElements, base, 'a changed combat root cannot borrow an old draft')
    c.state.combat.breakDamageElements = base
    add(c, '9007199254740996')
    assert.deepEqual(base, original, 'external map replacement also forces detachment')
})

test('damage journal keeps bounded key ordering and ended effects for Free-before-Hurt lookups', () => {
    const c = context()
    for (let i = 0; i < 2048; i++) add(c, String(9007199254740993n + BigInt(i)))
    const map = c.state.combat.breakDamageElements
    add(c, '7')
    assert.equal(Object.keys(map).length, 2048)
    assert.equal(map['9007199254740993'], undefined)
    assert.equal(Object.keys(map)[0], '7', 'numeric keys retain the original Object.keys eviction order')
    add(c, '9007199254749999')
    assert.equal(map['7'], undefined)
    const before = map['9007199254749999']
    free(c, '9007199254749999')
    assert.equal(c.state.combat.breakDamageElements, map)
    assert.equal(Object.keys(map).length, 2048)
    assert.equal(map['9007199254749999'].config_id, 108001062)
    assert.equal(map['9007199254749999'].ended_at, 10)
    assert.equal(before.ended_at, undefined)
})

test('native UID journal retains FIFO after request-local queue compaction and repeated updates', () => {
    const c = context(),
        first = 9007199254740993n
    for (let i = 0; i < 4098; i++) add(c, String(first + BigInt(i)))
    const map = c.state.combat.breakDamageElements,
        oldest = String(first + 2050n),
        keys = Object.keys(map)
    assert.equal(keys.length, 2048)
    assert.equal(keys[0], oldest)
    add(c, oldest)
    free(c, oldest)
    assert.deepEqual(Object.keys(map), keys, 'updating or freeing a retained UID never reorders it')
    add(c, String(first))
    assert.equal(map[oldest], undefined)
    assert.equal(Object.keys(map).at(-1), String(first), 'reinserted evicted uint64 key goes to the tail')
    add(c, '7')
    assert.equal(Object.keys(map)[0], '7')
    add(c, String(first + 5000n))
    assert.equal(map['7'], undefined, 'mixed numeric keys retain the existing generic eviction semantics')
})

test('journal copying matches spread for special keys, Symbols and changing property descriptors', () => {
    const symbol = Symbol('history'),
        make = () => {
            const source = Object.create({ inherited: { ignored: true } })
            Object.defineProperty(source, 'gate', {
                enumerable: true,
                get() {
                    delete source.gone
                    Object.defineProperty(source, 'later', { enumerable: false })
                    source.added = { ignored: true }
                    return { value: 1 }
                },
            })
            Object.assign(source, { gone: {}, later: {} })
            Object.defineProperty(source, '__proto__', { value: { ordinary: true }, enumerable: true })
            Object.defineProperty(source, 'readonly', { value: {}, enumerable: true })
            Object.defineProperty(source, 'hidden', { value: {} })
            source[symbol] = { symbol: true }
            return source
        },
        expected = { ...make() },
        c = context(make()),
        id = '9007199254740994'
    add(c, id)
    const actual = c.state.combat.breakDamageElements
    expected[id] = actual[id]
    assert.deepEqual(actual, expected)
    assert.deepEqual(Reflect.ownKeys(actual), Reflect.ownKeys(expected))
    assert.deepEqual(Object.getOwnPropertyDescriptors(actual), Object.getOwnPropertyDescriptors(expected))
    assert.equal(Object.getPrototypeOf(actual), Object.prototype)
    assert.equal(Object.hasOwn(actual, '__proto__'), true)
    const next = context(actual),
        nextId = '9007199254740995'
    add(next, nextId)
    const expectedNext = { ...actual, [nextId]: next.state.combat.breakDamageElements[nextId] }
    assert.deepEqual(next.state.combat.breakDamageElements, expectedNext, 'owned data maps keep Symbols and keys')
    assert.deepEqual(
        Object.getOwnPropertyDescriptors(next.state.combat.breakDamageElements),
        Object.getOwnPropertyDescriptors(expectedNext),
    )
    assert.equal(Object.hasOwn(actual, nextId), false)
})

test('a throwing historical getter cannot publish a partially copied journal', () => {
    const source = { '9007199254740993': {} },
        c = context(source)
    Object.defineProperty(source, 'bad', {
        enumerable: true,
        get() {
            throw Error('historical-copy-failed')
        },
    })
    assert.throws(() => add(c, '9007199254740994'), /historical-copy-failed/)
    assert.equal(c.state.combat.breakDamageElements, source)
    assert.equal(Object.hasOwn(source, '9007199254740994'), false)
})

test('integer-key boundaries retain original eviction order alongside long uint64 keys', () => {
    const first = 9007199254740993n,
        rows = Array.from({ length: 2048 }, (_, i) => [String(first + BigInt(i)), {}])
    for (const [key, indexed] of [
        ['0', true],
        ['4294967294', true],
        ['4294967295', false],
        ['4294967296', false],
        ['0000000001', false],
        ['1e9', false],
        ['0xfffffffe', false],
        ['99999999999999999999', false],
    ]) {
        const c = context(Object.fromEntries(rows))
        add(c, key)
        add(c, '9007199254759999')
        const map = c.state.combat.breakDamageElements
        assert.equal(Object.keys(map).length, 2048)
        assert.equal(Object.hasOwn(map, key), !indexed, key)
        assert.equal(Object.hasOwn(map, String(first + 1n)), indexed, key)
        assert.equal(Object.keys(map).at(-1), '9007199254759999')
    }
})

test('a copied key list survives Free and existing-key updates before the first insertion', () => {
    const first = 9007199254740993n,
        owner = context()
    for (let i = 0; i < 2048; i++) add(owner, String(first + BigInt(i)))
    const source = owner.state.combat.breakDamageElements,
        original = structuredClone(source),
        c = context(source)
    c.now = 11
    free(c, String(first))
    add(c, String(first + 1n))
    const copy = c.state.combat.breakDamageElements
    add(c, '9007199254759999')
    assert.equal(c.state.combat.breakDamageElements, copy)
    assert.equal(Object.keys(copy).length, 2048)
    assert.equal(copy[String(first)], undefined, 'Free did not remove or reorder the oldest key before eviction')
    assert.equal(Object.keys(copy)[0], String(first + 1n))
    assert.equal(Object.keys(copy).at(-1), '9007199254759999')
    assert.deepEqual(source, original, 'the copied queue never mutates the source map or its rows')
})
