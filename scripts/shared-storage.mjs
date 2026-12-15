import { createHash } from 'node:crypto'

// Only live references require a current room. Leave receipts and closed
// runs intentionally outlive their membership rows.
export function checkSharedLinks(db, tables, accounts, bindings) {
    const owners = new Set(accounts.map((a) => a.id))
    if (tables.includes('chat_messages')) {
        for (const { sender_id, chat_type, target_id } of db
            .prepare('SELECT DISTINCT sender_id,chat_type,target_id FROM chat_messages')
            .iterate()) {
            if (!owners.has(sender_id)) throw Error('Unknown chat sender')
            if (chat_type !== 0) continue
            const id = Number(target_id)
            if (String(id) !== target_id || !owners.has(id)) throw Error('Unknown direct chat recipient')
        }
    }
    const linked = new Set()
    for (const prefix of ['legacy_match', 'team_v2']) {
        const modern = prefix === 'team_v2',
            rooms = prefix + '_rooms',
            members = prefix + '_members'
        if (!tables.includes(rooms) && !tables.includes(members)) continue
        if (!tables.includes(rooms) || !tables.includes(members)) throw Error('Incomplete shared room tables')
        const index = new Map()
        for (const row of db.prepare('SELECT * FROM ' + members).iterate()) {
            if (!owners.has(row.player_id) || index.has(row.player_id)) throw Error('Orphan or duplicate shared member')
            index.set(row.player_id, row)
        }
        const runs = new Map()
        if (modern && tables.includes('team_v2_runs')) {
            for (const row of db
                .prepare(
                    "SELECT v.* FROM team_v2_runs v JOIN team_v2_rooms r ON v.id=json_extract(r.payload,'$.run_id')",
                )
                .iterate())
                runs.set(row.id, row)
        }
        for (const roomRow of db.prepare('SELECT * FROM ' + rooms).iterate()) {
            const room = JSON.parse(roomRow.payload)
            if (
                String(room.id) !== String(roomRow.id) ||
                !Array.isArray(room.members) ||
                !room.members.some((m) => m.id === room.captain) ||
                (modern && room.revision !== roomRow.revision)
            )
                throw Error('Invalid shared room identity')
            for (const m of room.members) {
                const ref = index.get(m.id)
                if (!ref || (modern ? ref.team_id !== roomRow.id || ref.site !== m.site : ref.room_id !== roomRow.id))
                    throw Error('Shared membership index mismatch')
                index.delete(m.id)
            }
            if (!modern || !room.run_id) continue
            const row = runs.get(room.run_id)
            if (!row || row.team_id !== roomRow.id || row.generation !== room.run_generation)
                throw Error('Shared run generation mismatch')
            const run = JSON.parse(row.payload)
            if (
                run.id !== row.id ||
                run.team_id !== room.id ||
                run.generation !== row.generation ||
                run.revision !== row.revision ||
                run.phase !== row.phase ||
                !['admitting', 'loading', 'playing', 'complete', 'failed'].includes(run.phase) ||
                !Number.isSafeInteger(run.generation) ||
                run.generation <= 0 ||
                run.captain !== room.captain ||
                !Array.isArray(run.members)
            )
                throw Error('Invalid shared run identity')
            const active = run.members.filter((m) => !Object.hasOwn(run.departures ?? {}, m.id))
            for (const member of room.members) {
                if (!run.members.some((m) => m.id === member.id && m.site === member.site && m.lease === member.lease))
                    throw Error('Shared room lease mismatch')
            }
            for (const m of active) {
                if (!room.members.some((member) => member.id === m.id)) throw Error('Missing active shared member')
                if (run.phase === 'admitting') continue
                const player = bindings.get(m.id),
                    ref = player?.ref
                if (
                    !ref ||
                    ref.id !== run.id ||
                    ref.generation !== run.generation ||
                    !Number.isSafeInteger(ref.lease) ||
                    ref.lease <= 0 ||
                    ref.lease !== m.lease ||
                    !Number.isSafeInteger(ref.entry_instance_id) ||
                    ref.entry_instance_id <= 0 ||
                    ref.entry_instance_id !== player.instance ||
                    !Number.isSafeInteger(run.map_id) ||
                    run.map_id <= 0 ||
                    player.map !== run.map_id ||
                    player.entryMap !== run.map_id ||
                    linked.has(m.id)
                )
                    throw Error('Invalid shared player binding: ' + m.id)
                linked.add(m.id)
            }
        }
        if (index.size) throw Error('Orphan shared membership index')
    }
    if (linked.size !== bindings.size) throw Error('Orphan shared player binding')
}

// Stream one row at a time, including full SQLite integers. Do not put
// account identifiers, chat text or command payloads in the report.
function fingerprint(stmt) {
    const hash = createHash('sha256')
    let count = 0
    const typed = (_, value) => (typeof value === 'bigint' ? { integer: String(value) } : value)
    hash.update(JSON.stringify(stmt.columns().map((c) => c.name)))
    for (const row of stmt.raw().safeIntegers().iterate()) {
        hash.update(JSON.stringify(row, typed))
        count++
    }
    return { count, sha256: hash.digest('hex') }
}
const fixed = new Set(['chat_messages', 'admin_operations', 'request_log', 'sequences', 'sqlite_sequence'])
export function sharedProof(db) {
    const proof = {}
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").pluck().all()
    for (const name of tables) {
        if (!fixed.has(name) && !/^(team_v2|legacy_match)_[a-z0-9_]+$/.test(name)) continue
        const columns = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').pluck().all(name)
        const order = columns.length ? columns.map((key) => '"' + key.replaceAll('"', '""') + '"').join(',') : 'rowid'
        // Older audit rows predate the optional scene receipt. Hash their
        // absent marker as SQL NULL, including the new column on both sides.
        const projection =
            name === 'request_log' &&
            !db.prepare("SELECT 1 FROM pragma_table_info('request_log') WHERE name='scene_commit'").get()
                ? '*,NULL AS scene_commit'
                : '*'
        proof[name] = fingerprint(db.prepare('SELECT ' + projection + ' FROM "' + name + '" ORDER BY ' + order))
    }
    const uid = db.prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name='public_uid'").get()
    proof.accounts = fingerprint(
        db.prepare(
            `SELECT id,open_id,created_at,${uid ? 'public_uid' : 'NULL AS public_uid'} FROM accounts ORDER BY id`,
        ),
    )
    const commits = tables.includes('receipts')
        ? "SELECT account_id,to_revision AS revision,batch_id FROM receipts WHERE domain='@commit' AND source_key='' ORDER BY account_id"
        : tables.includes('store_batch_head')
          ? 'SELECT account_id,revision,batch_id FROM store_batch_head ORDER BY account_id'
          : 'SELECT NULL AS account_id,NULL AS revision,NULL AS batch_id WHERE 0'
    proof.batchHeads = fingerprint(db.prepare(commits))
    return proof
}
export function checkSharedProof(db, expected) {
    const current = sharedProof(db)
    for (const [name, prior] of Object.entries(expected))
        if (current[name]?.sha256 !== prior.sha256 || current[name].count !== prior.count)
            throw Error('Shared storage mismatch: ' + name)
    for (const [name, row] of Object.entries(current))
        if (!Object.hasOwn(expected, name) && row.count) throw Error('Unexpected populated shared table: ' + name)
}
