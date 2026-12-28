// Native WeakMap leases belong to the private state, not a socket/global
// emitter. Legacy writers pay one lookup; reads never generate notifications.
const writers = new WeakMap()
const sourceRecorders = new WeakMap()
export function recordRequestSources(state, paths) {
    sourceRecorders.set(state, paths)
    return () => sourceRecorders.delete(state)
}
export function recordRequestSource(state, path, prefix = '') {
    const paths = sourceRecorders.get(state)
    if (paths) paths.add(prefix ? prefix + path : path)
}
const rawDrafts = new WeakMap()
const branches = new Set(['', 'world', 'combat', 'player', 'player.heros_info'])
// Only state headers are wrapped. Arrays, maps and DTO values stay ordinary
// cloneable data; in-place row producers use requestRowWrite explicitly.
export function requestWriteDraft(state, { ignore = new Set(), read = Reflect.get, alias = () => {} } = {}) {
    const proxies = new WeakMap()
    function wrap(target, path) {
        if (
            !target ||
            typeof target !== 'object' ||
            Array.isArray(target) ||
            Object.isFrozen(target) ||
            !branches.has(path)
        )
            return target
        let proxy = proxies.get(target)
        if (proxy) return proxy
        const changed = (key) => {
            const field = path ? path + '.' + key : String(key)
            if (!ignore.has(field)) requestStateWrite(state, field)
        }
        proxy = new Proxy(target, {
            get(object, key) {
                const value = Reflect.get(object, key)
                return typeof key === 'string' ? wrap(value, path ? path + '.' + key : key) : value
            },
            set(object, key, value) {
                value = rawDrafts.get(value) ?? value
                const previous = Object.hasOwn(object, key) ? read(object, key) : undefined
                const equal = Object.is(previous, value) && Object.hasOwn(object, key)
                const result = Reflect.set(object, key, value)
                if (result && !equal) changed(key)
                return result
            },
            deleteProperty(object, key) {
                const exists = Object.hasOwn(object, key),
                    result = Reflect.deleteProperty(object, key)
                if (exists && result) changed(key)
                return result
            },
        })
        proxies.set(target, proxy)
        rawDrafts.set(proxy, target)
        alias(target, proxy)
        return proxy
    }
    return wrap(state, '')
}
export function bindRequestWrites(state, work, header, capture) {
    const raw = rawDrafts.get(state) ?? state
    const writer = {
        work,
        header,
        dirty: new Set(),
        rows: new Map(),
        capture,
        runtime: false,
        read: (path) => path.split('.').reduce((value, key) => value?.[key], raw),
    }
    writers.set(raw, writer)
    writers.set(state, writer)
}
export function requestStateWrite(state, path) {
    recordRequestSource(state, path)
    writers.get(state)?.dirty.add(path)
}
export function flushRequestWrites(state) {
    const writer = writers.get(state)
    if (!writer || (!writer.dirty.size && !writer.rows.size)) return false
    const paths = [...writer.dirty].sort(),
        roots = []
    writer.dirty.clear()
    for (const path of paths) {
        if (roots.some((root) => path.startsWith(root + '.'))) continue
        roots.push(path)
        const value = writer.read(path)
        if (writer.capture?.(path, value, rawDrafts.get(state) ?? state) === false) {
            writer.runtime = true
            writer.runtimePaths ??= new Set()
            writer.runtimePaths.add(path)
        } else writer.work.patch('@state', path, { value })
    }
    const rows = writer.rows
    writer.rows = new Map()
    for (const [source, items] of rows)
        for (const [key, row] of items) {
            if (writer.work.get(source, key) === undefined) writer.work.insert(source, key, row)
            else writer.work.patch(source, key, row)
        }
    return true
}
export const requestRuntimeChanged = (state) => writers.get(state)?.runtime === true
export const requestRuntimePaths = (state) => [...(writers.get(state)?.runtimePaths ?? [])]
export function requestRowWrite(state, source, row, key = row.guid) {
    recordRequestSource(state, source)
    const writer = writers.get(state)
    if (writer) {
        let rows = writer.rows.get(source)
        if (!rows) writer.rows.set(source, (rows = new Map()))
        rows.set(key, row)
    }
}
export function requestProgressWrite(state, root, field, ids) {
    if (ids.length) recordRequestSource(state, root + '.' + field)
    const writer = writers.get(state)
    if (!writer || !ids.length) return
    const { work, header } = writer,
        value = state[root]
    for (const id of ids) {
        const source = root + '.' + field,
            row = value[field][id]
        if (work.get(source, id) === undefined) work.insert(source, id, row)
        else work.patch(source, id, row)
    }
    work.patch(root, 'head', header(root, value))
}
export function requestHeaderWrite(state, root) {
    const writer = writers.get(state)
    if (writer) writer.work.patch(root, 'head', writer.header(root, state[root]))
}
export function requestFact(state, type, value) {
    writers.get(state)?.work.fact(type, value)
}
export function requestWork(state) {
    return writers.get(state)?.work
}
