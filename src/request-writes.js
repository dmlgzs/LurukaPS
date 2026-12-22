// Native WeakMap leases belong to the private state, not a socket/global
// emitter. Legacy writers pay one lookup; reads never generate notifications.
const writers = new WeakMap()
export function bindRequestWrites(state, work, header) {
    const read = (path) => path.split('.').reduce((value, key) => value?.[key], state)
    writers.set(state, {
        work,
        header,
        state: (path) => work.patch('@state', path, { value: read(path) }),
    })
}
export function requestStateWrite(state, path) {
    writers.get(state)?.state(path)
}
export function requestRowWrite(state, source, row, key = row.guid) {
    const work = writers.get(state)?.work
    if (work) work.patch(source, key, row)
}
export function requestProgressWrite(state, root, field, ids) {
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
