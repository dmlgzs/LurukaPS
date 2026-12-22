// A command owns this small journal. Repositories supply immutable committed
// rows; only rows actually written are copied. No protocol or SQL policy lives
// here, and publishing/committing belongs to the request coordinator.
export const REMOVE_FIELD = Symbol('remove request field')

export function requestRowKey(key) {
    if (typeof key === 'number' && !Number.isSafeInteger(key)) throw Error('Inexact request row key')
    if (!['string', 'number', 'bigint'].includes(typeof key) || String(key) === '')
        throw Error('Invalid request row key')
    return String(key)
}
const keyOf = requestRowKey
function data(value) {
    if (value === null || typeof value !== 'object') {
        if (typeof value === 'function' || typeof value === 'symbol') throw Error('Non-data request value')
        return value
    }
    const copy = structuredClone(value),
        seen = new WeakSet()
    function seal(item) {
        if (item === null || typeof item !== 'object' || seen.has(item)) return
        if (!Array.isArray(item) && ![null, Object.prototype].includes(Object.getPrototypeOf(item)))
            throw Error('Unsupported request data object')
        seen.add(item)
        for (const value of Object.values(item)) seal(value)
        Object.freeze(item)
    }
    seal(copy)
    return copy
}
function record(value) {
    if (!value || Array.isArray(value) || ![null, Object.prototype].includes(Object.getPrototypeOf(value)))
        throw Error('Request row must be a data record')
}
const differs = (before, after, field) =>
    Object.hasOwn(before ?? {}, field) !== Object.hasOwn(after ?? {}, field) ||
    !Object.is(before?.[field], after?.[field])

export class RequestWork {
    #read
    #validate
    #base = new Map()
    #rows = new Map()
    #facts = []
    #actors = new Set()
    #notices = []
    #status = 'open'
    #reads = 0
    #writes = 0

    constructor({ owner, revision, read, validate = () => {} }) {
        if (typeof read !== 'function' || typeof validate !== 'function') throw Error('Missing request repository')
        this.owner = keyOf(owner)
        this.revision = revision
        this.#read = read
        this.#validate = validate
        Object.freeze(this)
    }
    #open() {
        if (this.#status !== 'open') throw Error('Request work is not open')
    }
    #bucket(index, source) {
        if (typeof source !== 'string' || !source) throw Error('Invalid request source')
        let rows = index.get(source)
        if (!rows) index.set(source, (rows = new Map()))
        return rows
    }
    #original(source, key) {
        const rows = this.#bucket(this.#base, source)
        if (!rows.has(key)) {
            const row = this.#read(source, key)
            if (row !== undefined) {
                record(row)
                if (!Object.isFrozen(row)) throw Error('Request repository returned a mutable row')
            }
            rows.set(key, row)
            this.#reads++
        }
        return rows.get(key)
    }
    get(source, key) {
        this.#open()
        key = keyOf(key)
        const changed = this.#rows.get(source)?.get(key)
        return changed ? changed.after : this.#original(source, key)
    }
    #stage(source, key, after, candidates, changedFields, previous) {
        const before = this.#original(source, key)
        this.#validate(source, key, after)
        const fields = [...new Set(candidates ?? [...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter(
            (field) => differs(before, after, field),
        )
        const rows = this.#bucket(this.#rows, source)
        if (!fields.length && (before === undefined) === (after === undefined)) {
            rows.delete(key)
            if (!rows.size) this.#rows.delete(source)
        } else
            rows.set(key, {
                source,
                key,
                before,
                after,
                fields: Object.freeze(fields),
                operation: before === undefined ? 'insert' : after === undefined ? 'delete' : 'update',
            })
        this.#writes++
        this.#notices.push(
            Object.freeze({
                source,
                key,
                before: previous,
                after,
                fields: Object.freeze(
                    changedFields ?? [...new Set([...Object.keys(previous ?? {}), ...Object.keys(after ?? {})])],
                ),
                operation: previous === undefined ? 'insert' : after === undefined ? 'delete' : 'update',
            }),
        )
        return after
    }
    patch(source, key, patch) {
        this.#open()
        record(patch)
        key = keyOf(key)
        const current = this.get(source, key)
        if (current === undefined) throw Error('Request row does not exist')
        let after
        const touched = []
        for (const [field, value] of Object.entries(patch)) {
            if (
                value === REMOVE_FIELD
                    ? !Object.hasOwn(current, field)
                    : Object.hasOwn(current, field) && Object.is(current[field], value)
            )
                continue
            after ??= { ...current }
            touched.push(field)
            if (value === REMOVE_FIELD) delete after[field]
            else
                Object.defineProperty(after, field, {
                    value: data(value),
                    writable: true,
                    configurable: true,
                    enumerable: true,
                })
        }
        return after
            ? this.#stage(
                  source,
                  key,
                  Object.freeze(after),
                  [...(this.#rows.get(source)?.get(key)?.fields ?? []), ...touched],
                  touched,
                  current,
              )
            : current
    }
    insert(source, key, value) {
        this.#open()
        record(value)
        key = keyOf(key)
        if (this.get(source, key) !== undefined) throw Error('Request row already exists')
        return this.#stage(source, key, data(value), undefined, undefined, undefined)
    }
    remove(source, key) {
        this.#open()
        key = keyOf(key)
        if (this.get(source, key) === undefined) return false
        this.#stage(source, key, undefined, undefined, undefined, this.get(source, key))
        return true
    }
    fact(type, value) {
        this.#open()
        if (typeof type !== 'string' || !type) throw Error('Invalid request fact')
        const fact = Object.freeze({ type, value: data(value) })
        this.#facts.push(fact)
        this.#notices.push(Object.freeze({ fact }))
    }
    dirtyActor(guid) {
        this.#open()
        this.#actors.add(keyOf(guid))
    }
    changes() {
        this.#open()
        return Object.freeze({
            rows: Object.freeze(
                [...this.#rows.values()].flatMap((rows) => [...rows.values()].map((row) => Object.freeze({ ...row }))),
            ),
            facts: Object.freeze(this.#facts.slice()),
            dirtyActors: Object.freeze([...this.#actors]),
        })
    }
    view() {
        this.#open()
        return Object.freeze({
            owner: this.owner,
            revision: this.revision,
            get: (source, key) => this.get(source, key),
            ...this.changes(),
        })
    }
    checkpoint(cursor = 0) {
        this.#open()
        if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.#notices.length)
            throw Error('Invalid request change cursor')
        const rows = new Map(),
            facts = []
        for (let i = cursor; i < this.#notices.length; i++) {
            const notice = this.#notices[i]
            if (notice.fact) {
                facts.push(notice.fact)
                continue
            }
            let source = rows.get(notice.source)
            if (!source) rows.set(notice.source, (source = new Map()))
            let row = source.get(notice.key)
            if (!row)
                source.set(
                    notice.key,
                    (row = { source: notice.source, key: notice.key, before: notice.before, fields: new Set() }),
                )
            for (const field of notice.fields) row.fields.add(field)
            row.after = notice.after
        }
        const changed = []
        for (const source of rows.values())
            for (const row of source.values()) {
                const fields = [...row.fields].filter((field) => differs(row.before, row.after, field))
                if (!fields.length && (row.before === undefined) === (row.after === undefined)) continue
                changed.push(
                    Object.freeze({
                        ...row,
                        fields: Object.freeze(fields),
                        operation: row.before === undefined ? 'insert' : row.after === undefined ? 'delete' : 'update',
                    }),
                )
            }
        return Object.freeze({
            cursor: this.#notices.length,
            rows: Object.freeze(changed),
            facts: Object.freeze(facts),
        })
    }
    seal() {
        const changes = this.changes()
        this.#status = 'sealed'
        return Object.freeze({ owner: this.owner, revision: this.revision, ...changes })
    }
    abort() {
        if (this.#status === 'aborted') return
        this.#status = 'aborted'
        this.#rows.clear()
        this.#base.clear()
        this.#facts.length = 0
        this.#actors.clear()
        this.#notices.length = 0
        this.#read = this.#validate = undefined
    }
    get stats() {
        return {
            status: this.#status,
            reads: this.#reads,
            writes: this.#writes,
            rows: [...this.#rows.values()].reduce((sum, rows) => sum + rows.size, 0),
            facts: this.#facts.length,
            dirtyActors: this.#actors.size,
        }
    }
}
