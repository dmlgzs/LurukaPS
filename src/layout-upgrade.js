// Storage layout 5 keeps typed columns and a list of allowed kinds per table.
// Both come from the code, but a table keeps the shape it was created with. A
// field added later would then load normally and fail on the first save.
//
// Nothing here lists versions or changes. The current code builds an empty
// reference database, and an existing one receives whatever it lacks.
//
// Rows keep fields without a column in their JSON column, so an absent column
// loses nothing: those values move over when it is added. The players table has
// no such fallback. There, a missing column counts as new only if
// player-core-layout.js says so, and as damage otherwise.

import { recodeRows } from './entity-layout.js'
import { coreColumns, starterColumns } from './player-core-layout.js'

const quote = (name) => '"' + name.replaceAll('"', '""') + '"'
const kindList = /\bkind IN \(([^)]*)\)/

// The entries of a CREATE TABLE body: column definitions and table constraints.
function definitions(sql) {
    const start = sql.indexOf('(') + 1,
        entries = []
    let depth = 0,
        text = false,
        from = start
    for (let i = start; i < sql.length; i++) {
        const c = sql[i]
        if (c === "'") text = !text
        if (text) continue
        if (c === '(') depth++
        if (c === ',' && !depth) entries.push(sql.slice(from, i).trim())
        if (c === ',' && !depth) from = i + 1
        if (c === ')' && !depth--) {
            entries.push(sql.slice(from, i).trim())
            return { entries, end: i }
        }
    }
    throw Error('Unreadable table definition')
}
const definitionOf = (sql, column) => definitions(sql).entries.find((entry) => /^"?(\w+)"?/.exec(entry)?.[1] === column)

function shape(db) {
    const tables = new Map()
    for (const { name, sql } of db
        .prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all())
        tables.set(name, {
            sql,
            columns: new Map(
                db
                    .prepare('SELECT name,type FROM pragma_table_xinfo(?)')
                    .all(name)
                    .map((row) => [row.name, row.type]),
            ),
            kinds: kindList.exec(sql)?.[1].split(',') ?? null,
            key: db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').pluck().all(name).join(','),
            parents: db.prepare('SELECT "table" FROM pragma_foreign_key_list(?)').pluck().all(name),
        })
    const indexes = new Map(
        db
            .prepare("SELECT name,sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL")
            .all()
            .map((row) => [row.name, row.sql]),
    )
    return { tables, indexes }
}

export function planLayoutUpgrade(db, reference) {
    const actual = shape(db),
        expected = shape(reference),
        plan = { create: [], add: [], rebuild: [], index: [], notes: [], columns: new Map() }
    for (const [name, wanted] of expected.tables) {
        const found = actual.tables.get(name)
        if (!found) {
            plan.create.push(name)
            continue
        }
        if (found.key !== wanted.key)
            throw Error(`Unexpected v5 primary key for ${name}: expected ${wanted.key}, got ${found.key || 'none'}`)
        const missing = [...wanted.columns.keys()].filter((column) => !found.columns.has(column))
        const lost =
            name === 'players' &&
            missing.find((column) => coreColumns.includes(column) && !Object.hasOwn(starterColumns, column))
        if (lost) throw Error('Damaged player table: missing column ' + lost)
        for (const [column, type] of found.columns)
            if (!wanted.columns.has(column)) plan.notes.push(`unknown column ${name}.${column} is kept`)
            else if (wanted.columns.get(column) !== type)
                plan.notes.push(`${name}.${column} is ${type || 'untyped'}, expected ${wanted.columns.get(column)}`)
        for (const kind of found.kinds ?? [])
            if (wanted.kinds && !wanted.kinds.includes(kind)) plan.notes.push(`unknown kind ${kind} in ${name} is kept`)
        if (missing.length) plan.columns.set(name, missing)
        // SQLite cannot change a CHECK in place, nor add a mandatory column.
        if (
            wanted.kinds?.some((kind) => !found.kinds?.includes(kind)) ||
            missing.some((column) => /\bNOT NULL\b(?!.*\bDEFAULT\b)/i.test(definitionOf(wanted.sql, column)))
        ) {
            // Dropping a table deletes the rows that refer to it.
            if ([...actual.tables.values()].some((table) => table.parents.includes(name)))
                throw Error(`Table ${name} is referenced and cannot be rebuilt`)
            plan.rebuild.push(name)
        } else for (const column of missing) plan.add.push([name, column])
    }
    for (const name of expected.indexes.keys()) if (!actual.indexes.has(name)) plan.index.push(name)
    plan.pending = !!(plan.create.length || plan.add.length || plan.rebuild.length || plan.index.length)
    return { ...plan, actual, expected }
}

function rebuildTable(db, name, found, wanted) {
    const next = name + '__next',
        { entries, end } = definitions(wanted.sql),
        constraints = entries.filter((entry) => /^(PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY|CONSTRAINT)\b/i.test(entry)),
        // Columns and kinds this code does not know stay exactly as they are.
        extra = [...found.columns.keys()]
            .filter((column) => !wanted.columns.has(column))
            .map((column) => definitionOf(found.sql, column)),
        columns = [...entries.filter((entry) => !constraints.includes(entry)), ...extra],
        kinds = [...new Set([...(wanted.kinds ?? []), ...(found.kinds ?? [])])]
    const body = [...columns, ...constraints].join(',').replace(kindList, () => `kind IN (${kinds.join(',')})`)
    db.exec(`CREATE TABLE ${quote(next)}(${body}${wanted.sql.slice(end)}`)
    const shared = [...found.columns.keys()].map(quote).join(','),
        count = (table) =>
            db
                .prepare(`SELECT count(*) FROM ${quote(table)}`)
                .pluck()
                .get(),
        before = count(name)
    db.exec(`INSERT INTO ${quote(next)}(${shared}) SELECT ${shared} FROM ${quote(name)}`)
    if (count(next) !== before) throw Error('Layout upgrade lost rows of ' + name)
    const changed = db
        .prepare(
            `SELECT 1 FROM (SELECT ${shared} FROM ${quote(name)} EXCEPT SELECT ${shared} FROM ${quote(next)}) LIMIT 1`,
        )
        .get()
    if (changed) throw Error('Layout upgrade changed rows of ' + name)
    const attached = db
        .prepare("SELECT sql FROM sqlite_master WHERE type IN ('index','trigger') AND tbl_name=? AND sql IS NOT NULL")
        .pluck()
        .all(name)
    db.exec(`DROP TABLE ${quote(name)}; ALTER TABLE ${quote(next)} RENAME TO ${quote(name)}`)
    for (const sql of attached) db.exec(sql)
}

// All or nothing. The caller owns the file and has made a backup if one is due.
export function applyLayoutUpgrade(db, reference, plan = planLayoutUpgrade(db, reference)) {
    if (!plan.pending) return plan
    db.transaction(() => {
        const { actual, expected } = plan
        for (const name of plan.create) db.exec(expected.tables.get(name).sql)
        for (const [name, column] of plan.add)
            db.exec(`ALTER TABLE ${quote(name)} ADD COLUMN ${definitionOf(expected.tables.get(name).sql, column)}`)
        for (const name of plan.rebuild) rebuildTable(db, name, actual.tables.get(name), expected.tables.get(name))
        for (const [name, added] of plan.columns) recodeRows(db, name, added)
        for (const name of plan.index) db.exec(expected.indexes.get(name))
        const broken = db.pragma('foreign_key_check')
        if (broken.length) throw Error('Layout upgrade broke references in ' + broken[0].table)
        if (planLayoutUpgrade(db, reference).pending) throw Error('Layout upgrade is incomplete')
    }).immediate()
    return plan
}
