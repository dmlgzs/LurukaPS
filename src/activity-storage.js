// Preserve activity IDs on the parent rows. Each collection inside a
// cultivation run has its own order: adding an event must not renumber a
// different archive, ending or assistant. Arrays use positions to preserve
// repeated event IDs; dictionaries keep their exact keys (including ':').
const sections = {
    growup: [
        'event_datas',
        'assist_chars',
        'train_options',
        'trails',
        'final_wins',
        'evt_records',
        'end_data.complete_end',
    ],
    growupPermanent: ['levels', 'endings', 'upgrades'],
    growupArchive: ['archive', 'trails'],
    growupRuntime: ['eventReplies'],
}
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
// Day and week roll over independently. Keep each period's bounded
// counter map separate from level rewards, purchases and UI signatures.
const cycleKey = /^(head|\d+:\d+):(day|week|forever)$/
export function* seasonRows(seasons) {
    const periods = []
    for (const [id, entry] of Object.entries(seasons)) {
        if (cycleKey.test(id)) throw Error('Reserved activity period key')
        const daily = id === 'head'
        const tasks = daily ? entry : entry?.tasks
        if (!object(tasks) || (!daily && !/^\d+:\d+$/.test(id))) {
            yield [id, entry]
            continue
        }
        const shell = { ...tasks }
        for (const name of ['day', 'week', 'forever']) {
            const row = tasks[name]
            if (!object(row)) continue
            const { counts, ...period } = row
            shell[name] = {}
            periods.push([id + ':' + name, { period, condition_values: counts }, true])
        }
        yield [id, daily ? shell : { ...entry, tasks: shell }]
    }
    yield* periods
}
export function joinSeasons(rows) {
    const result = { ...rows }
    for (const [key, row] of Object.entries(rows)) {
        const match = cycleKey.exec(key)
        if (!match) continue
        const [, id, name] = match,
            daily = id === 'head',
            entry = result[id]
        const tasks = daily ? entry : entry?.tasks
        if (!object(row?.period) || !object(tasks?.[name]) || Object.keys(tasks[name]).length)
            throw Error('Invalid activity period owner')
        const period = { ...row.period }
        if (row.condition_values !== undefined) period.counts = row.condition_values
        const next = { ...tasks, [name]: period }
        result[id] = daily ? next : { ...entry, tasks: next }
        delete result[key]
    }
    return result
}
const prefix = '@cult:'
export function activityOwner(key) {
    return key.startsWith(prefix) ? key.slice(prefix.length, key.indexOf(':', prefix.length)) : key
}
function owner(row, path) {
    const [name, field] = path.split('.')
    if (!field) return [row, name]
    if (!object(row[name])) return []
    row[name] = { ...row[name] }
    return [row[name], field]
}
export function* activityRows(activities) {
    const batches = []
    for (const [id, entry] of Object.entries(activities)) {
        if (id.startsWith(prefix)) throw Error('Reserved activity row key')
        let head = entry
        if (object(entry) && /^(0|[1-9]\d*)$/.test(id))
            for (const [section, fields] of Object.entries(sections)) {
                if (!object(entry[section])) continue
                if (head === entry) head = { ...entry }
                const row = { ...entry[section] },
                    key = prefix + id + ':' + section
                head[section] = {}
                batches.push([[key, row]])
                for (const path of fields) {
                    const [parent, name] = owner(row, path)
                    const values = parent?.[name]
                    if (!object(values) && !Array.isArray(values)) continue
                    const entries = Object.entries(values)
                    // Keep unusual legacy arrays inline rather than dropping holes.
                    if (
                        Array.isArray(values) &&
                        (entries.length !== values.length ||
                            entries.some(([k, v], i) => String(i) !== k || v === undefined))
                    )
                        continue
                    parent[name] = Array.isArray(values) ? [] : {}
                    batches.push(entries.map(([k, v]) => [key + '.' + path + ':' + k, v]))
                }
            }
        yield [id, head]
    }
    for (const batch of batches) for (let i = 0; i < batch.length; i++) yield [batch[i][0], batch[i][1], i === 0]
}
export function joinActivities(rows) {
    const result = { ...rows },
        children = []
    for (const key of Object.keys(rows)) {
        if (!key.startsWith(prefix)) continue
        const id = activityOwner(key),
            name = key.slice(prefix.length + id.length + 1)
        delete result[key]
        if (!Object.hasOwn(result, id) || !object(result[id])) throw Error('Orphan cultivation row')
        if (name.includes(':')) {
            children.push([id, name, rows[key]])
            continue
        }
        if (
            !Object.hasOwn(sections, name) ||
            !object(rows[key]) ||
            !object(result[id][name]) ||
            Object.keys(result[id][name]).length
        )
            throw Error('Invalid cultivation section')
        const section = { ...rows[key] }
        for (const path of sections[name]) {
            const [parent, field] = owner(section, path)
            const target = parent?.[field]
            if (Array.isArray(target)) parent[field] = target.slice()
            else if (object(target)) parent[field] = { ...target }
        }
        result[id] = { ...result[id], [name]: section }
    }
    for (const [id, name, value] of children) {
        const dot = name.indexOf('.'),
            cut = name.indexOf(':'),
            section = name.slice(0, dot),
            path = name.slice(dot + 1, cut),
            key = name.slice(cut + 1)
        if (!Object.hasOwn(sections, section) || !sections[section].includes(path))
            throw Error('Invalid cultivation child')
        const row = result[id][section]
        if (!row || row === rows[id][section]) throw Error('Missing cultivation section')
        const [parent, field] = owner(row, path)
        const target = parent?.[field]
        if (Array.isArray(target)) {
            if (String(target.length) !== key) throw Error('Invalid cultivation array order')
            target.push(value)
        } else if (object(target) && !Object.hasOwn(target, key))
            Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true })
        else throw Error('Invalid cultivation dictionary')
    }
    return result
}
