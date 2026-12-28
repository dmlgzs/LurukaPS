import { requestRowKey } from './request-work.js'

const bucket = () => ({ any: new Set(), structural: new Set(), fields: new Map() })
function add(index, field, rule) {
    if (field === undefined) {
        index.any.add(rule)
        return
    }
    let rules = index.fields.get(field)
    if (!rules) index.fields.set(field, (rules = new Set()))
    rules.add(rule)
}
function select(index, row, selected) {
    if (!index) return
    const accept = (binding) => {
        if (!binding.test || binding.test(row)) selected.add(binding.rule)
    }
    for (const binding of index.any) accept(binding)
    if (row.operation !== 'update') for (const binding of index.structural) accept(binding)
    const fields = row.operation === 'update' ? row.fields : index.fields.keys()
    for (const field of fields) for (const binding of index.fields.get(field) ?? []) accept(binding)
}

// One compiled dependency index serves every owner. It contains functions and
// source declarations only; all input values and cursors belong to one flush.
export class RequestEffects {
    #sources = new Map()
    #facts = new Map()
    #count
    #cursors = new WeakMap()
    #inputs = new Map()
    #inputChildren = new Map()
    #inputAny = new Set()
    #allInputs = new Set()
    constructor(definitions) {
        const names = new Set()
        definitions.forEach((definition, order) => {
            if (
                typeof definition.id !== 'string' ||
                !definition.id ||
                names.has(definition.id) ||
                typeof definition.run !== 'function'
            )
                throw Error('Invalid or duplicate request effect')
            names.add(definition.id)
            const rule = Object.freeze({ id: definition.id, run: definition.run, order })
            for (const read of definition.reads ?? []) {
                if (typeof read.source !== 'string' || !read.source) throw Error('Invalid effect source')
                this.#allInputs.add(rule)
                const path =
                    read.source === '@state' ? (read.key === undefined ? '*' : requestRowKey(read.key)) : read.source
                for (const input of read.inputFields?.length
                    ? read.inputFields.map((field) => path + '.' + field)
                    : [path])
                    this.#registerInput(input, rule)
                if (read.test !== undefined && typeof read.test !== 'function')
                    throw Error('Invalid effect input predicate')
                const binding = { rule, test: read.test }
                if (typeof read.source !== 'string' || !read.source) throw Error('Invalid effect source')
                let source = this.#sources.get(read.source)
                if (!source) this.#sources.set(read.source, (source = { all: bucket(), keys: new Map() }))
                let index = source.all
                if (Object.hasOwn(read, 'key')) {
                    const key = requestRowKey(read.key)
                    index = source.keys.get(key)
                    if (!index) source.keys.set(key, (index = bucket()))
                }
                if (read.fields === undefined) add(index, undefined, binding)
                else if (!Array.isArray(read.fields)) throw Error('Invalid effect field list')
                else if (!read.fields.length) index.structural.add(binding)
                else
                    for (const field of read.fields) {
                        if (typeof field !== 'string' || !field) throw Error('Invalid effect field')
                        add(index, field, binding)
                    }
            }
            for (const type of definition.facts ?? []) {
                if (typeof type !== 'string' || !type) throw Error('Invalid effect fact')
                let rules = this.#facts.get(type)
                if (!rules) this.#facts.set(type, (rules = new Set()))
                rules.add(rule)
            }
        })
        this.#count = definitions.length
    }
    #registerInput(path, rule) {
        if (path === '*') {
            this.#inputAny.add(rule)
            return
        }
        let rules = this.#inputs.get(path)
        if (!rules) this.#inputs.set(path, (rules = new Set()))
        rules.add(rule)
        const parts = path.split('.')
        while (parts.length > 1) {
            parts.pop()
            const prefix = parts.join('.')
            let children = this.#inputChildren.get(prefix)
            if (!children) this.#inputChildren.set(prefix, (children = new Set()))
            children.add(rule)
        }
    }
    flush(work, { maxPasses = Math.max(16, this.#count + 1), context } = {}) {
        if (!Number.isSafeInteger(maxPasses) || maxPasses < 1) throw Error('Invalid request effect budget')
        let cursor = this.#cursors.get(work) ?? 0,
            passes = 0,
            runs = 0
        const executed = []
        try {
            for (;;) {
                const changes = work.checkpoint(cursor)
                if (changes.cursor === cursor) {
                    this.#cursors.set(work, cursor)
                    return { passes, runs, executed }
                }
                cursor = changes.cursor
                const batches = new Map()
                const batch = (rule) => {
                    let value = batches.get(rule)
                    if (!value) batches.set(rule, (value = { rows: new Set(), facts: [], invalidated: new Set() }))
                    return value
                }
                for (const row of changes.rows) {
                    const source = this.#sources.get(row.source)
                    if (!source) continue
                    const selected = new Set()
                    select(source.all, row, selected)
                    select(source.keys.get(row.key), row, selected)
                    // Header journals report a leaf path. Parent dependencies
                    // consume only that changed member, not a copied full root.
                    if (row.source === '@state') {
                        let parts = row.key.split('.'),
                            before = row.before?.value,
                            after = row.after?.value
                        while (parts.length > 1) {
                            const member = parts.pop()
                            before = { [member]: before }
                            after = { [member]: after }
                            select(
                                source.keys.get(parts.join('.')),
                                {
                                    ...row,
                                    key: parts.join('.'),
                                    before: { value: before },
                                    after: { value: after },
                                },
                                selected,
                            )
                        }
                    }
                    for (const rule of selected) batch(rule).rows.add(row)
                }
                for (const fact of changes.facts) {
                    if (fact.type === 'request.sources') {
                        for (const path of fact.value.paths) {
                            const selected = new Set(this.#inputAny)
                            if (path === '*') for (const rule of this.#allInputs) selected.add(rule)
                            else {
                                const parts = path.split('.')
                                do {
                                    for (const rule of this.#inputs.get(parts.join('.')) ?? []) selected.add(rule)
                                    parts.pop()
                                } while (parts.length)
                                for (const rule of this.#inputChildren.get(path) ?? []) selected.add(rule)
                            }
                            for (const rule of selected) batch(rule).invalidated.add(path)
                        }
                    } else for (const rule of this.#facts.get(fact.type) ?? []) batch(rule).facts.push(fact)
                }
                if (!batches.size) {
                    this.#cursors.set(work, cursor)
                    return { passes, runs, executed }
                }
                if (++passes > maxPasses) throw Error('Request effects did not stabilize')
                for (const [rule, input] of [...batches].sort(([a], [b]) => a.order - b.order)) {
                    const result = rule.run(
                        work,
                        Object.freeze({
                            rows: Object.freeze([...input.rows]),
                            facts: Object.freeze(input.facts),
                            invalidated: Object.freeze([...input.invalidated]),
                        }),
                        context,
                    )
                    if (typeof result?.then === 'function') {
                        void Promise.resolve(result).catch(() => {})
                        throw Error('Asynchronous request effect is forbidden')
                    }
                    runs++
                    executed.push(rule.id)
                }
            }
        } catch (error) {
            work.abort()
            throw error
        }
    }
}
