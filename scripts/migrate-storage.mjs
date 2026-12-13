import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { Store } from '../src/store.js'
import { CombatLayout, createLayout, removeLayout } from '../src/combat-layout.js'
import { PlayerSections, createLegacySections } from '../src/player-sections.js'

function checkDatabase(db) {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok' || db.pragma('foreign_key_check').length)
        throw Error('Database integrity check failed')
}
function validate(id, state) {
    if (state.player?.basic_info?.id !== undefined && String(state.player.basic_info.id) !== String(id))
        throw Error('Owner mismatch: ' + id)
    for (const rows of [state.pets, state.player?.heros_info?.heros, state.player?.sbag_infos?.items]) {
        if (!rows) continue
        const seen = new Set()
        for (const row of rows) {
            const guid = String(row.guid)
            if (
                !/^\d+$/.test(guid) ||
                BigInt(guid) > 0xffffffffffffffffn ||
                seen.has(BigInt(guid)) ||
                (typeof row.guid === 'number' && !Number.isSafeInteger(row.guid))
            )
                throw Error('Invalid or duplicate GUID: ' + id)
            seen.add(BigInt(guid))
        }
    }
}
function checkNumbers(text) {
    JSON.parse(text, (_, value) => {
        if (
            typeof value === 'number' &&
            (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
        )
            throw Error('Unsafe numeric value in legacy save')
        return value
    })
}
// Source is never opened with Store: its constructor can initialize old schemas.
export async function migrateStorage(source, target, { reverse = false } = {}) {
    const db = new Database(source, { readonly: true, fileMustExist: true })
    let version
    try {
        db.pragma('query_only = ON')
        version = db.pragma('user_version', { simple: true })
        if (!(reverse ? version === 5 : [3, 4].includes(version))) throw Error('Unexpected source schema ' + version)
        checkDatabase(db)
        fs.closeSync(fs.openSync(target, 'wx', 0o600))
        await db.backup(target)
    } finally {
        db.close()
    }
    const candidate = new Store(target, { exclusive: true })
    const digests = new Map()
    const dest = candidate.db
    let omitted = 0
    try {
        const accounts = dest.prepare('SELECT account_id FROM players ORDER BY account_id').all()
        const read = dest.prepare('SELECT account_id,revision,state FROM players WHERE account_id=?')
        dest.transaction(() => {
            if (!reverse) createLayout(dest)
            else createLegacySections(dest)
            const reader = reverse ? new CombatLayout(dest) : new PlayerSections(dest)
            const writer = reverse ? new PlayerSections(dest) : new CombatLayout(dest)
            const save = dest.prepare('UPDATE players SET state=? WHERE account_id=? AND revision=?')
            const manifest = reverse
                ? null
                : dest.prepare(`INSERT INTO player_extensions
                (account_id,namespace,source_key,ordinal,owner,source_revision,source_hash,codec_version,updated_at_ms,payload)
                VALUES(?,'@migration','source',0,'legacy',?,?,5,?,?)`)
            for (const account of accounts) {
                const row = read.get(account.account_id)
                const id = row.account_id
                checkNumbers(row.state)
                const state = JSON.parse(row.state)
                if (!reverse) {
                    const parts = reader.read.all(id)
                    if (parts.length && !state.__playerSections) throw Error('Orphan sections: ' + id)
                    for (const part of parts) checkNumbers(part.payload)
                }
                reader.restore(id, row, state, false)
                validate(id, state)
                const sourceHash = hash(state)
                const omit = state.combat?.breakDamageElements !== undefined
                if (state.combat?.breakDamageElements !== undefined) {
                    delete state.combat.breakDamageElements
                    omitted++
                }
                const next = writer.pack(id, state, row.revision)
                if (save.run(next.json, id, row.revision).changes !== 1) throw Error('Migration revision mismatch')
                writer.write(id, next.changes)
                manifest?.run(
                    id,
                    row.revision,
                    sourceHash,
                    Date.now(),
                    JSON.stringify({ sourceVersion: version, omitted: omit ? ['combat.breakDamageElements'] : [] }),
                )
                const restored = JSON.parse(next.json)
                writer.clear?.()
                writer.restore(id, { revision: row.revision }, restored, false)
                if (!isDeepStrictEqual(restored, state)) throw Error('Round-trip mismatch for player ' + id)
                digests.set(id, hash(restored))
            }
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
    const reopened = new Store(target, { exclusive: true })
    try {
        checkDatabase(reopened.db)
        for (const [id, expected] of digests)
            if (hash(reopened.load(id).state) !== expected) throw Error('Reopen mismatch: ' + id)
        return {
            sourceVersion: version,
            version: reopened.layoutVersion,
            players: digests.size,
            omittedRuntimeJournals: omitted,
            verified: true,
        }
    } finally {
        reopened.close()
    }
}
function hash(state) {
    return createHash('sha256')
        .update(
            JSON.stringify(state, (_, v) =>
                v && typeof v === 'object' && !Array.isArray(v)
                    ? Object.fromEntries(
                          Object.keys(v)
                              .sort()
                              .map((k) => [k, v[k]]),
                      )
                    : v,
            ),
        )
        .digest('hex')
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    const [source, target, flag] = process.argv.slice(2)
    if (!source || !target || (flag && flag !== '--export-v4'))
        throw Error('Usage: node scripts/migrate-storage.mjs SOURCE NEW_FILE [--export-v4]')
    console.log(await migrateStorage(source, target, { reverse: flag === '--export-v4' }))
}
