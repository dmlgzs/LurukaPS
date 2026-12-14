import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { Store } from '../src/store.js'
import { checkSharedProof } from './shared-storage.mjs'
import { CombatLayout, createLayout, removeLayout } from '../src/combat-layout.js'
import { PlayerSections, createLegacySections } from '../src/player-sections.js'

import { checkDatabase, inspectStorage, hash, orderHash } from './storage-preflight.mjs'

// Only the private candidate can have an intermediate schema. Reserve a
// non-runnable version while converting one account per transaction.
const inProgress = 50005
// Presence is migration evidence only. The live header remains authoritative.
function sourcePresence(state) {
    return JSON.stringify(
        Object.fromEntries(
            Object.entries(state).map(([key, value]) => [
                key,
                value === null
                    ? 'null'
                    : Array.isArray(value)
                      ? value.length
                          ? 'array'
                          : 'empty-array'
                      : typeof value === 'object' && !Object.keys(value).length
                        ? 'empty-object'
                        : typeof value,
            ]),
        ),
    )
}
// Recovery files are named after the destination. A new main file must
// never inherit a different database's rollback journal or WAL.
function requireUnusedDestination(target) {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
        if (fs.lstatSync(target + suffix, { throwIfNoEntry: false }))
            throw Object.assign(Error('EEXIST: destination already exists: ' + target + suffix), { code: 'EEXIST' })
    }
}
export async function migrateStorage(source, target, { reverse = false } = {}) {
    requireUnusedDestination(target)
    const stage = target + '.partial-' + randomUUID()
    const db = new Database(source, { readonly: true, fileMustExist: true })
    let report
    try {
        db.pragma('query_only = ON')
        const revision = db.pragma('data_version', { simple: true })
        report = db.transaction(() => inspectStorage(db))()
        if (reverse !== (report.version === 5)) throw Error('Unexpected source schema ' + report.version)
        const disk = fs.statfsSync(path.dirname(path.resolve(target)), { bigint: true })
        const bytes =
            BigInt(db.pragma('page_count', { simple: true })) * BigInt(db.pragma('page_size', { simple: true }))
        if (disk.bavail * disk.bsize < bytes * 4n) throw Error('Not enough free space for migration and verification')
        fs.closeSync(fs.openSync(stage, 'wx', 0o600))
        await db.backup(stage)
        if (db.pragma('data_version', { simple: true }) !== revision) throw Error('Source changed during backup')
    } finally {
        db.close()
    }
    const version = report.version
    const candidate = new Store(stage)
    const dest = candidate.db
    const digests = new Map()
    let omitted = 0
    try {
        dest.transaction(() => {
            dest.pragma('user_version = ' + inProgress)
            if (reverse) createLegacySections(dest)
            else createLayout(dest)
        }).immediate()
        const reader = reverse ? new CombatLayout(dest) : new PlayerSections(dest)
        const writer = reverse ? new PlayerSections(dest) : new CombatLayout(dest)
        const read = dest.prepare('SELECT revision,state FROM players WHERE account_id=?')
        const save = dest.prepare('UPDATE players SET state=? WHERE account_id=? AND revision=?')
        const manifest = reverse
            ? null
            : dest.prepare(`INSERT INTO player_extensions
        (account_id,namespace,source_key,ordinal,owner,source_revision,source_hash,codec_version,updated_at_ms,payload,status,presence)
        VALUES(?,'@migration','source',0,'legacy',?,?,5,?,?,'verified',?)`)
        const apply = dest.transaction(({ id, revision, digest, order }) => {
            const row = read.get(id),
                state = JSON.parse(row.state)
            reader.restore(id, row, state, false)
            if (row.revision !== revision || hash(state) !== digest || orderHash(state) !== order)
                throw Error('Backup mismatch for account ' + id)
            const omit = state.combat?.breakDamageElements !== undefined
            if (omit) {
                delete state.combat.breakDamageElements
                omitted++
            }
            const next = writer.pack(id, state, revision)
            if (save.run(next.json, id, revision).changes !== 1) throw Error('Migration revision mismatch')
            writer.write(id, next.changes, revision)
            const restored = JSON.parse(next.json)
            writer.clear?.()
            writer.restore(id, { revision }, restored, false)
            if (!isDeepStrictEqual(restored, state) || orderHash(restored) !== order)
                throw Error('Round-trip mismatch for player ' + id)
            manifest?.run(
                id,
                revision,
                digest,
                Date.now(),
                JSON.stringify({
                    sourceId: report.sourceId,
                    sourceVersion: version,
                    omitted: omit ? ['combat.breakDamageElements'] : [],
                }),
                sourcePresence(state),
            )
            digests.set(id, { digest: hash(restored), order })
        })
        for (const account of report.players) apply.immediate(account)
        dest.transaction(() => {
            if (reverse) {
                dest.exec(`INSERT INTO store_batch_head(account_id,revision,batch_id)
                    SELECT account_id,to_revision,batch_id FROM receipts WHERE domain='@commit' AND source_key=''`)
                removeLayout(dest)
            } else {
                dest.exec(`INSERT INTO receipts(account_id,domain,source_key,ordinal,payload,from_revision,to_revision,batch_id)
                    SELECT account_id,'@commit','',0,'{}',revision-1,revision,batch_id FROM store_batch_head;
                    DROP TABLE store_batch_head;
                    DROP TABLE player_sections;`)
            }
            dest.pragma('user_version = ' + (reverse ? 4 : 5))
            checkDatabase(dest)
        }).immediate()
    } finally {
        candidate.close()
    }

    const reopened = new Store(stage)
    try {
        checkDatabase(reopened.db)
        checkSharedProof(reopened.db, report.shared)
        for (const [id, { digest, order }] of digests) {
            const state = reopened.load(id).state
            if (hash(state) !== digest || orderHash(state) !== order) throw Error('Reopen mismatch: ' + id)
        }
    } finally {
        reopened.close()
    }
    // Atomic, no-replace publication. Never rename over a concurrently created file.
    requireUnusedDestination(target)
    fs.linkSync(stage, target)
    fs.unlinkSync(stage)
    return {
        sourceVersion: version,
        version: reverse ? 4 : 5,
        sourceId: report.sourceId,
        players: digests.size,
        omittedRuntimeJournals: omitted,
        verified: true,
    }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    const [source, target, flag] = process.argv.slice(2)
    if (!source || !target || (flag && flag !== '--export-v4'))
        throw Error('Usage: node scripts/migrate-storage.mjs SOURCE NEW_FILE [--export-v4]')
    console.log(await migrateStorage(source, target, { reverse: flag === '--export-v4' }))
}
