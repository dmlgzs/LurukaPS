// Structural inspection only. Do not run login, repairs, clocks or rewards.
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sharedProof, checkSharedLinks } from './shared-storage.mjs'
import { CombatLayout } from '../src/combat-layout.js'
import { PlayerSections } from '../src/player-sections.js'

const tablesRoot =
    process.env.LURUKAPS_TABLES ||
    process.env.AZUR_TABLES ||
    fileURLToPath(new URL('../../Tables/Tables/', import.meta.url))
export function checkDatabase(db) {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok' || db.pragma('foreign_key_check').length)
        throw Error('Database integrity check failed')
}
export function hash(state) {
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
// Canonical content hashes deliberately sort object keys. Keep a separate
// witness for dictionaries whose iteration drives eviction or presentation.
const orderedCombat = [
    'entities',
    'skills',
    'bullets',
    'elements',
    'summons',
    'summonRequests',
    'serverBreakHurtReceipts',
    'serverBreakReceipts',
    'jointStrikeReceipts',
    'skillEffects',
    'shields',
    'perfectDefenses',
    'combineAttacks',
]
export function orderHash(state) {
    const battle = state.combat,
        cooldown = battle?.heroCooldowns
    const keys = (value) => Object.keys(value ?? {})
    return hash([
        keys(state.worldObjects),
        Object.entries(state.activities ?? {}).map(([id, entry]) => [id, keys(entry?.growupRuntime?.eventReplies)]),
        ...orderedCombat.map((name) => keys(battle?.[name])),
        keys(battle?.hurt_receipts?.receipt?.recent),
        keys(cooldown?.pending_charges),
        keys(cooldown?.actors).map((id) => [id, keys(cooldown.actors[id])]),
    ])
}
function exact(text) {
    return JSON.parse(text, (_, value) => {
        if (
            typeof value === 'number' &&
            (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
        )
            throw Error('Unsafe numeric value in legacy save')
        return value
    })
}
// This is evidence about the import, never a live source of player fields.
export function sourcePresence(state) {
    return Object.fromEntries(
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
    )
}
export function sourceRecord(id, revision, state) {
    const omitJournal = state.combat?.breakDamageElements !== undefined
    const presence = sourcePresence(state)
    // The legacy manifest describes the imported shape after omission,
    // while the source digest must still cover the original journal.
    if (omitJournal && Object.keys(state.combat).length === 1) presence.combat = 'empty-object'
    return {
        id,
        revision,
        digest: hash(state),
        presenceHash: hash(presence),
        omitJournal,
    }
}
export function sourceIdentity(version, accounts, players) {
    return hash([
        version,
        accounts.map(({ id, open_id }) => ({ id, open_id })),
        players.map((p) => [p.id, p.revision, p.digest]),
    ])
}
export function checkMigrationManifest(db, { version, sourceId, players }) {
    const actual = db
        .prepare("SELECT * FROM player_extensions WHERE namespace='@migration' ORDER BY account_id")
        .iterate()
    let index = 0
    for (const row of actual) {
        const player = players[index++]
        if (!player) throw Error('Unexpected migration manifest row')
        const expected = {
            sourceId,
            sourceVersion: version,
            omitted: player.omitJournal ? ['combat.breakDamageElements'] : [],
        }
        if (
            row.account_id !== player.id ||
            row.source_key !== 'source' ||
            row.owner !== 'legacy' ||
            row.ordinal !== 0 ||
            row.status !== 'verified' ||
            row.codec_version !== 5 ||
            row.source_revision !== player.revision ||
            row.source_hash !== player.digest ||
            hash(exact(row.presence)) !== player.presenceHash ||
            !isDeepStrictEqual(exact(row.payload), expected)
        )
            throw Error('Migration manifest mismatch: ' + player.id)
    }
    if (index !== players.length) throw Error('Missing migration manifest row')
}
function identities(id, rows) {
    const seen = new Set()
    for (const row of rows ?? []) {
        const guid = String(row.guid)
        if (
            !/^(0|[1-9]\d*)$/.test(guid) ||
            BigInt(guid) > 0xffffffffffffffffn ||
            seen.has(guid) ||
            (typeof row.guid === 'number' && !Number.isSafeInteger(row.guid))
        )
            throw Error('Invalid or duplicate GUID: ' + id)
        seen.add(guid)
    }
    return seen
}
function audit(id, state, known) {
    if (state.player?.basic_info?.id !== undefined && String(state.player.basic_info.id) !== String(id))
        throw Error('Owner mismatch: ' + id)
    const heroes = state.player?.heros_info?.heros,
        pets = state.pets
    const owned = { hero_id: identities(id, heroes), pet_id: identities(id, pets) }
    for (const rows of [
        state.player?.sbag_infos?.items,
        state.player?.soulessence_infos?.soulessences,
        state.ornaments,
        state.petEggs,
    ])
        identities(id, rows)
    const temporary = { hero_id: new Set(), pet_id: new Set() }
    for (const source of [state.trialGroup, state.cultTrial, state.abyssRun]) {
        for (const row of source?.heroes ?? []) temporary.hero_id.add(String(row.guid))
        for (const row of source?.pets ?? []) temporary.pet_id.add(String(row.guid))
    }
    if (state.npcArenaTrialTrainer?.hero) temporary.hero_id.add(String(state.npcArenaTrialTrainer.hero.guid))
    let temporarySlots = 0
    for (const mgr of state.player?.group_mgrs ?? [])
        for (const group of mgr.groups ?? []) {
            for (const field of ['hero_id', 'pet_id']) {
                const seen = new Set()
                for (const slot of group.heros ?? []) {
                    const guid = String(slot[field] ?? 0)
                    if (guid === '0') continue
                    if (seen.has(guid)) throw Error('Duplicate formation slot: ' + id + ' ' + field)
                    seen.add(guid)
                    if (owned[field].has(guid)) continue
                    if (temporary[field].has(guid)) {
                        temporarySlots++
                        continue
                    }
                    throw Error('Orphan formation reference: ' + id + ' ' + field + ' ' + guid)
                }
            }
        }
    const unknown = {}
    for (const [table, rows, key] of [
        ['hero', heroes, 'conf_id'],
        ['pet', pets, 'config_id'],
        ['soulessence', state.player?.soulessence_infos?.soulessences, 'id'],
        ['accessory', state.ornaments, 'id'],
        ['task', state.tasks, 'task_id'],
        ['home_building', state.home?.builds, 'build_id'],
    ]) {
        if (!rows?.length) continue
        if (!known.has(table)) {
            const file = path.join(tablesRoot, table + '.json')
            known.set(
                table,
                fs.existsSync(file) ? new Set(JSON.parse(fs.readFileSync(file, 'utf8')).map((r) => r.id)) : null,
            )
        }
        const catalogue = known.get(table)
        if (!catalogue) continue
        const missing = new Set()
        for (const row of rows) if (row[key] !== undefined && !catalogue.has(row[key])) missing.add(row[key])
        if (missing.size) unknown[table] = [...missing]
    }
    return {
        temporarySlots,
        unknown,
        fields: Object.keys(state),
        empty: Object.keys(state).filter(
            (k) => state[k] && typeof state[k] === 'object' && !Object.keys(state[k]).length,
        ),
        markers: Object.keys(state)
            .filter((k) => /Version$|^schema$/.test(k))
            .map((k) => [k, state[k]]),
    }
}
export function inspectStorage(db) {
    const version = db.pragma('user_version', { simple: true })
    if (![3, 4, 5].includes(version)) throw Error('Unexpected source schema ' + version)
    checkDatabase(db)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").pluck().all()
    const reader = version === 5 ? new CombatLayout(db) : version === 4 ? new PlayerSections(db) : null
    const accounts = db.prepare('SELECT id,open_id FROM accounts ORDER BY id').all()
    const players = [],
        bindings = new Map(),
        known = new Map()
    const read = db.prepare('SELECT revision,state FROM players WHERE account_id=?')
    if (db.prepare('SELECT count(*) FROM players').pluck().get() !== accounts.length)
        throw Error('Orphan player or account')
    if (
        version === 3 &&
        tables.includes('player_sections') &&
        db.prepare('SELECT 1 FROM player_sections LIMIT 1').get()
    )
        throw Error('Unexpected v3 partitions')
    for (const { id } of accounts) {
        const row = read.get(id)
        if (!row || !Number.isSafeInteger(row.revision) || row.revision < 0)
            throw Error('Missing player or invalid revision: ' + id)
        const state = exact(row.state)
        if (version === 4) {
            const parts = reader.read.all(id)
            if (parts.length && !state.__playerSections) throw Error('Orphan sections: ' + id)
            row.sections = Object.fromEntries(
                parts.map(({ name, payload }) => {
                    exact(payload)
                    return [name, payload]
                }),
            )
        } else if (state.__playerSections !== undefined) throw Error('Unexpected legacy manifest: ' + id)
        reader?.restore(id, row, state, false)
        if (state.sharedTeamRun)
            bindings.set(id, {
                ref: state.sharedTeamRun,
                instance: state.entrust?.run?.instance_id,
                entryMap: state.entrust?.run?.map_id,
                map: state.world?.map_id,
            })
        players.push({
            ...sourceRecord(id, row.revision, state),
            order: orderHash(state),
            ...audit(id, state, known),
        })
    }
    checkSharedLinks(db, tables, accounts, bindings)
    return {
        version,
        tables,
        shared: sharedProof(db),
        players,
        sourceId: sourceIdentity(version, accounts, players),
        unavailableTables: [...known].filter(([, v]) => !v).map(([name]) => name),
    }
}
export function preflight(source) {
    const db = new Database(source, { readonly: true, fileMustExist: true })
    try {
        db.pragma('query_only = ON')
        return db.transaction(() => inspectStorage(db))()
    } finally {
        db.close()
    }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    console.log(JSON.stringify(preflight(process.argv[2]), null, 2))
}
