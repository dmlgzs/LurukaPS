// Tables and columns come exclusively from this registry, never from save keys.
// Nullable columns represent an absent property. Explicit nulls and legacy
// values of a different wire type retain their exact shape in extra.
import { isDeepStrictEqual } from 'node:util'

function collection(table, options) {
    const fields = []
    for (const type of ['integer', 'text', 'flag', 'json']) {
        for (const name of options[type]?.split(' ') ?? []) {
            const [field, column = field] = name.split(':')
            fields.push({ field, column, type })
        }
    }
    return { table, fields, ...options }
}
const layouts = new Map([
    [
        'pets',
        collection('pets', {
            key: 'guid',
            array: true,
            integer:
                'config_id feature color lv rank exp base_lv favor_lv favor_val box_id type satiety_val roulette_pos gene_state grade work_status capacity_id daily_favor_count daily_favor_time speed wear_skin_id customized_id colorful special catch_item',
            flag: 'is_lock can_not_release',
            text: 'pet_name hero_id:hero_guid soul_link_level origin_key work_build',
            json: 'gene_infos comprehension inherent_skills labor_infos talent_id daily_favor_val appearance',
        }),
    ],
    [
        'petHandbook',
        collection('pet_handbook', {
            integer:
                'pet_id lv exp rewarded_lv max_level max_talent total_exp max_favor obtain_count source report_reward_times',
            json: 'colors colorfuls tasks completed_tasks',
        }),
    ],
    [
        'worldObjects',
        collection('world_objects', {
            integer: 'obj_id last_reward_step time:time_s next_time:next_time_s',
            flag: 'complete active discovered',
            json: 'state_data pos claims expand_data',
        }),
    ],
    [
        'storyWatches',
        collection('stories', {
            integer: 'story_id story_type tag first_time:first_time_s last_time:last_time_s click_count',
            flag: 'full_watch',
        }),
    ],
])
const keyColumn = (spec) => spec.key ?? 'source_key'
const keyOf = (spec, value, key) => {
    if (!spec.key) return key
    const id = value[spec.key]
    if (typeof id !== 'string' || !/^(0|[1-9]\d*)$/.test(id) || BigInt(id) > 0xffffffffffffffffn)
        throw Error('Invalid ' + spec.table + ' identity')
    return id
}
export function createCollections(db) {
    for (const spec of layouts.values()) {
        const key = keyColumn(spec)
        const fields = spec.fields.map(({ column, type }) => {
            if (type === 'json') return column + ' TEXT CHECK(' + column + ' IS NULL OR json_valid(' + column + '))'
            if (type === 'flag') return column + ' INTEGER CHECK(' + column + ' IN (0,1))'
            return column + (type === 'text' ? ' TEXT' : ' INTEGER')
        })
        db.exec(`CREATE TABLE ${spec.table}(
        account_id INTEGER NOT NULL REFERENCES players(account_id) ON DELETE CASCADE,
        ${key} TEXT NOT NULL,ordinal INTEGER NOT NULL,${fields.join(',')},
        extra TEXT CHECK(extra IS NULL OR json_valid(extra)),
        PRIMARY KEY(account_id,${key})) WITHOUT ROWID`)
    }
}
export function removeCollections(db) {
    for (const spec of layouts.values()) db.exec('DROP TABLE ' + spec.table)
}
function encode(spec, value) {
    const extra = { ...value }
    if (spec.key) delete extra[spec.key]
    const data = spec.fields.map(({ field, type }) => {
        const v = extra[field]
        if (v === undefined) return null
        if (type === 'json') {
            delete extra[field]
            return JSON.stringify(v)
        }
        if (
            type === 'flag'
                ? typeof v !== 'boolean'
                : type === 'text'
                  ? typeof v !== 'string'
                  : !Number.isSafeInteger(v)
        )
            return null
        delete extra[field]
        return type === 'flag' ? Number(v) : v
    })
    data.push(Object.keys(extra).length ? JSON.stringify(extra) : null)
    return data
}
function decode(spec, key, values) {
    const row = JSON.parse(values.at(-1) ?? '{}')
    if (spec.key) row[spec.key] = key
    for (const [i, { field, type }] of spec.fields.entries()) {
        const value = values[i]
        if (value === null) continue
        if (Object.hasOwn(row, field)) throw Error('Duplicate stored field ' + field)
        row[field] = type === 'json' ? JSON.parse(value) : type === 'flag' ? Boolean(value) : value
    }
    return row
}
export function collectionWriter(db) {
    const queries = new Map()
    return (id, changes) => {
        for (const [name, key, ordinal, values] of changes ?? []) {
            let sql = queries.get(name)
            if (!sql) {
                const spec = layouts.get(name),
                    pk = keyColumn(spec)
                const cols = ['ordinal', ...spec.fields.map((f) => f.column), 'extra']
                sql = {
                    remove: db.prepare(`DELETE FROM ${spec.table} WHERE account_id=? AND ${pk}=?`),
                    save: db.prepare(`INSERT INTO ${spec.table}(account_id,${pk},${cols}) VALUES(?,?,${cols.map(() => '?')})
                    ON CONFLICT(account_id,${pk}) DO UPDATE SET ${cols.map((c) => c + '=excluded.' + c)}`),
                }
                queries.set(name, sql)
            }
            if (ordinal === -1) sql.remove.run(id, key)
            else sql.save.run(id, key, ordinal, ...values)
        }
    }
}
function empty(spec) {
    return { value: spec.array ? [] : {}, rows: new Map(), chars: 0 }
}
function append(group, key, row) {
    if (group.rows.has(key)) throw Error('Duplicate v5 collection key ' + key)
    group.rows.set(key, row)
    group.chars += row.chars
    if (Array.isArray(group.value)) group.value.push(row.value)
    else Object.defineProperty(group.value, key, { value: row.value, enumerable: true })
}
function record(spec, key, ordinal, values, freeze) {
    const chars = key.length + values.reduce((size, v) => size + (typeof v === 'string' ? v.length : 8), 160)
    return { ordinal, chars, value: freeze(decode(spec, key, values)) }
}
export function readCollections(db, id, index, freeze) {
    for (const [name, spec] of layouts) {
        const pk = keyColumn(spec)
        const group = empty(spec)
        for (const row of db.prepare(`SELECT * FROM ${spec.table} WHERE account_id=? ORDER BY ordinal`).iterate(id)) {
            const values = spec.fields.map((f) => row[f.column])
            values.push(row.extra)
            append(group, row[pk], record(spec, row[pk], row.ordinal, values, freeze))
        }
        if (group.rows.size) {
            Object.freeze(group.value)
            index.collections.set(name, group)
            index.chars += group.chars
        }
    }
}
export function restoreCollections(state, index, borrow) {
    const sizes = state.__collections ?? {}
    delete state.__collections
    for (const name of Object.keys(sizes)) {
        const spec = layouts.get(name),
            group = index.collections.get(name)
        if (!spec || Object.hasOwn(state, name) || (group?.rows.size ?? 0) !== sizes[name])
            throw Error('Invalid collection ' + name)
        const value = group?.value ?? Object.freeze(spec.array ? [] : {})
        state[name] = borrow ? value : structuredClone(value)
    }
    for (const name of index.collections.keys())
        if (!Object.hasOwn(sizes, name)) throw Error('Orphan collection ' + name)
}
export function packCollections(state, previous, freeze) {
    const changes = [],
        groups = new Map(),
        sizes = {}
    let chars = 0
    for (const [name, spec] of layouts) {
        const old = previous.get(name),
            input = state[name]
        if (input === undefined) {
            if (old) for (const key of old.rows.keys()) changes.push([name, key, -1])
            continue
        }
        if (!input || typeof input !== 'object' || Array.isArray(input) !== Boolean(spec.array))
            throw Error('Invalid ' + name)
        let group = old
        if (old?.value !== input) {
            group = empty(spec)
            let ordinal = 0
            for (const [k, value] of Object.entries(input)) {
                if (value === undefined && !spec.array) continue
                const key = keyOf(spec, value, k)
                let row = old?.rows.get(key)
                if (!row || row.ordinal < ordinal || !isDeepStrictEqual(value, row.value)) {
                    const encoded = encode(spec, value)
                    row = record(spec, key, ordinal, encoded, freeze)
                    changes.push([name, key, ordinal, encoded])
                }
                ordinal = row.ordinal + 1
                append(group, key, row)
            }
            if (old) for (const key of old.rows.keys()) if (!group.rows.has(key)) changes.push([name, key, -1])
            Object.freeze(group.value)
        }
        sizes[name] = group.rows.size
        groups.set(name, group)
        chars += group.chars
    }
    return { groups, changes, sizes, chars }
}
