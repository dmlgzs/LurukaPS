// v5 P1: one current combat context per player, distinguished by runtimeEpoch.
// The v3/v4 source remains usable until an explicit offline cutover.
import { equalData } from './plain-data.js'
import { SharedDraft } from './shared-draft.js'
import { deflateSync, inflateSync } from 'node:zlib'
import { isDeepStrictEqual } from 'node:util'
import { isEnergySnapshot } from './roster-index.js'
import { BreakReceiptSnapshot, heldEffects, savedEffects } from './damage-journal.js'
import { lazyMailHistory, historyBodyReader } from './mail-history.js'
import { changedRows, publishRows } from './dirty-rows.js'
import { lentFields } from './query-draft.js'
import { petDelta } from './roster-draft.js'
import {
    createCore,
    removeCore,
    coreColumns,
    starterColumns,
    storedCoreColumns,
    movementCore,
    coreSize,
    packCore,
    restoreCore,
    coreDelta,
    columnWriter,
    completeRequestContext,
    requestCoreSources,
    allocatorCore,
    isAllocator,
    isContextField,
    isCoreField,
    walletColumns,
} from './player-core-layout.js'
import {
    createCollections,
    checkStorageKeys,
    removeCollections,
    collectionWriter,
    packCollections,
    prepareCollectionUpdates,
    checkCollectionUpdate,
    requestHeaderValue,
    requestStateRow,
    readonlyRequestRosters,
    writableLayouts,
    publishCollections,
    readCollections,
    collectionReaders,
    rankReader,
    copyDecoded,
    sealCollection,
    inOrder,
    restoreCollections,
    adoptCollections,
    collectionParents,
    collectionView,
} from './entity-layout.js'
const location = {
    map_id: 'current_map_id',
    point_id: 'point_id',
    angle: 'angle',
    area_id: 'area_id',
    control_ready: 'control_guid',
    mount: 'mount_guid',
    x: 'pos_x',
    y: 'pos_y',
    z: 'pos_z',
}
const combatColumns = {
    hp: 'hp',
    sp: 'sp',
    alive_state: 'alive_state',
    rescue_val: 'rescue_val',
    generation: 'generation',
    max_hp: 'max_hp',
    level: 'level',
    config_id: 'config_id',
    pack_id: 'pack_id',
    slot: 'slot',
    hp_phase: 'hp_phase',
    uuid: 'uuid',
    hero_id: 'hero_guid',
    owner_guid: 'owner_guid',
    updated_at_ms: 'updated_at_ms',
    charge_count: 'charge_count',
}
const dictionaries = new Set([
    'entities',
    'bullets',
    'skills',
    'elements',
    'summons',
    'petSp',
    'energyRemainders',
    'energyNaturalRemainders',
    'heroCooldowns',
    'enemyActivations',
    'enemyAlivePending',
    'enemyTerminals',
    'breakValues',
    'serverBreaks',
    'serverBreakCounts',
    'serverBreakLocks',
    'monsterScenes',
    'serverBreakHurtReceipts',
    'summonRequests',
    'hitSpRecovery',
])
const presentation = 'enemyPresentation:'
const unopenedMaps = new WeakMap()
const trackingDeaths = 'ext.petTrackingDeaths:'
const cooldown = 'cooldown:'
const cooldownColumns = { charge_count: 'charge_count', skill_id: 'config_id' }
const nested = new Map([
    ['petGuidMigration', ['aliases', 'sources']],
    ['anniversaryClientReports', ['recent', 'receipts']],
    ['mailboxV1', ['views', 'history', 'requests', 'claims', 'all']],
    ['pamiMail', ['letters']],
    ['captureTalentProgress', ['captures']],
    ['playableCompletionProgress', ['entries']],
    ['battleMessageProgress', ['values', 'sources']],
    ['petPuzzleProgress', ['facts']],
    ['petHandbookBonuses', ['own', 'elements']],
])
const namespace = (name, key) => (name === 'petGuidMigration' ? 'ext.petMigration.' : 'ext.' + name + '.') + key
const nestedDomain = new Map([
    ['gacha.draw', ['gacha', 'draw_receipts']],
    ['energySpec', ['combat', 'energySpecs']],
])
for (const [name, fields] of nested) for (const field of fields) nestedDomain.set(namespace(name, field), [name, field])
const displayColumns = { runtimeEpoch: 'runtime_epoch', pack_id: 'pack_id' }
const actorRoots = new Set(['combatReportHighWaterMs', 'trialGroup', 'retiredNpcArenaSummonTrainer'])
const byRoot = new Map([
    ['retiredTrialActors', 'retiredTrialActors'],
    ['retiredNpcArenaActors', 'retiredNpcArenaActors'],
    ['petCatchPreviews', 'ext.preview'],
    ['petCatchCards', 'ext.catchCards'],
    ['itemAcquisitionCounts', 'ext.items'],
])
const byDomain = new Map([...byRoot].map(([k, v]) => [v, k]))
const mailDomain = 'ext.mail'
const mailHistory = namespace('mailboxV1', 'history')
const mailVersion = "json_extract(payload,'$.mailbox_version')"
const mailSize = 'length(CAST(payload AS BLOB))+length(source_key)+128'
const denseMail = `CASE WHEN typeof(ordinal)='integer' AND source_key=CAST(ordinal AS TEXT)
    AND (owner IS NULL OR owner='/mailboxV1/history')
    AND typeof(${mailVersion})='text' AND ${mailVersion}=CAST(ordinal+1 AS TEXT) THEN 1 ELSE 0 END`
byDomain.set(mailDomain, 'mail')
const businessReceipts = new Set([
    'taskAfterReceipts',
    'taskEvents',
    'taskFinishReceipts',
    'petCaptureResults',
    'taskSceneReceipts',
    'petHandbookCastReceipts',
    'storyKillReceipts',
    'taskItemActionReceipts',
    'taskDeliveries',
    'hatchReceipts',
    'playableChoiceReceipts',
    'playableScoreClaims',
    'bossFirstChests',
    'playableStageClaims',
    'hatchCardReceipts',
    'kiboDuelChallengeClaims',
    'claims',
    'firstShareReward',
])
const receipts = new Set([
    'gacha.draw',
    ...businessReceipts,
    'breakBlock',
    'recentBlock',
    'serverBreakHurtReceipts',
    'summonRequests',
    'hitSpRecovery',
    'hurt_receipts',
    'recent',
])
// These domains use different business keys. Keep unknown historical keys
// intact rather than projecting them into the player's current task epoch.
const taskKeys = new Map([
    ['taskFinishReceipts', 2],
    ['taskSceneReceipts', 3],
    ['taskEvents', 4],
    ['taskAfterReceipts', 4],
    ['taskDeliveries', 4],
    ['taskItemActionReceipts', 5],
    ['playableChoiceReceipts', 3],
])
function taskScope(kind, key) {
    const parts = key.split(':')
    if (
        parts.length !== taskKeys.get(kind) ||
        !/^[1-9]\d*$/.test(parts[0]) ||
        !/^(0|[1-9]\d*)$/.test(parts[1]) ||
        !Number.isSafeInteger(Number(parts[1]))
    )
        return {}
    return { scope_key: parts[0], epoch: Number(parts[1]) }
}
const rewardFields = { value: 'reward_lines' }
const receiptFields = new Map([
    ['gacha.draw', { pool: 'fingerprint', time: 'created_at_ms', reply: 'result' }],
    ['hatchReceipts', { generation_version: 'generation' }],
    ['hatchCardReceipts', { consumed_at: 'created_at_ms', status: 'outcome' }],
    ['petCaptureResults', { time: 'created_at_ms' }],
    ['storyKillReceipts', { time: 'created_at_ms' }],
])
export function ensureLayoutColumns(db) {
    checkStorageKeys(db)
    function add(table, columns) {
        const present = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table))
        for (const [name, type] of Object.entries(columns))
            if (!present.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
    }
    add('players', starterColumns)
    add('request_log', { scene_commit: 'TEXT' })
    add('combat_states', breakColumns)
    add('receipts', {
        generation: 'INTEGER',
        created_at_ms: 'INTEGER CHECK(created_at_ms IS NULL OR created_at_ms%1000=0)',
        outcome: 'TEXT',
        fingerprint:
            'TEXT CHECK(fingerprint IS NULL OR (json_valid(fingerprint) AND json_array_length(fingerprint)=2))',
        result: 'TEXT CHECK(result IS NULL OR json_valid(result))',
    })
    add('player_extensions', {
        generation: 'INTEGER',
        status: 'TEXT',
        presence: 'TEXT CHECK(presence IS NULL OR json_valid(presence))',
    })
    db.exec(`CREATE INDEX IF NOT EXISTS mail_history_page ON player_extensions(
        account_id,ordinal,(${denseMail}),(${mailSize})
    ) WHERE namespace='${mailHistory}'`)
}
const cold = new Set([
    'pets',
    'worldObjects',
    'petCatchPreviews',
    'storyWatches',
    'playableEnemies',
    'combatEnemyPresentations',
    'petHandbook',
    'gacha',
    'mall',
])
const domains = ['combat_states', 'receipts', 'player_extensions']
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const tableFor = (kind) => (receipts.has(kind) ? 1 : kind.startsWith('ext.') ? 2 : 0)

const timers = {
    map_id: 'map_id',
    runtimeEpoch: 'runtime_epoch',
    runtimeActivatedAtMs: 'activated_at_ms',
    report_count: 'report_count',
    energyUpdatedAt: 'energy_updated_at_s',
    energyUpdatedAtMs: 'energy_updated_at_ms',
    energyModel: 'energy_model',
    energyLocalTimeMs: 'energy_local_time_ms',
    energyLocalRunning: 'energy_local_running',
    energyRecoverActive: 'energy_recover_active',
    nextEnemyGeneration: 'next_enemy_generation',
    last_base_time: 'last_base_time_ms',
}
const energyFields = { owner: 'owner_guid' }
const breakColumns = { break_percent: 'INTEGER', break_count: 'INTEGER' }
const breakFields = {
    val: 'break_value',
    weak_state: 'weak_state',
    chg_time_p: 'high_water_ms',
    generation: 'generation',
    pack_id: 'pack_id',
}
const textCols = new Set([
    'exact_value',
    'uuid',
    'hero_guid',
    'owner_guid',
    'activated_at_ms',
    'last_base_time_ms',
    'high_water_ms',
])
const flags = new Set(['energy_local_running', 'energy_recover_active'])
const decimalColumns = new Set(['energy_remainder', 'natural_remainder'])
const attrs = [
    ...new Set([
        ...Object.values(combatColumns),
        ...Object.values(timers),
        ...Object.values(breakFields),
        ...Object.keys(breakColumns),
        ...decimalColumns,
    ]),
]

const coords = Object.values(location)
const mapSlot = coords.indexOf(location.map_id)
export const indexedMap = (index) => index?.position?.[mapSlot] ?? undefined
export function removeLayout(db) {
    if (db.prepare("SELECT 1 FROM pragma_table_info('players') WHERE name='scene_commit'").get())
        db.exec('ALTER TABLE players DROP COLUMN scene_commit')
    db.exec('ALTER TABLE players DROP COLUMN layout_version')
    removeCore(db)
    removeCollections(db)
    db.exec('DROP TABLE combat_states; DROP TABLE player_extensions; DROP TABLE receipts;')
    for (const name of coords) db.exec('ALTER TABLE players DROP COLUMN ' + name)
}
export function createLayout(db) {
    db.exec('ALTER TABLE players ADD COLUMN layout_version INTEGER NOT NULL DEFAULT 5 CHECK(layout_version=5)')
    createCore(db)
    createCollections(db)
    for (const col of coords)
        db.exec(`ALTER TABLE players ADD COLUMN ${col} ${col.endsWith('_guid') ? 'TEXT' : 'INTEGER'}`)
    db.exec(`CREATE TABLE combat_states(
 account_id INTEGER NOT NULL REFERENCES players(account_id) ON DELETE CASCADE,
 kind TEXT NOT NULL,entity_key TEXT NOT NULL,ordinal INTEGER NOT NULL,
 ${attrs.map((k) => k + (textCols.has(k) ? ' TEXT' : decimalColumns.has(k) ? ' TEXT' : flags.has(k) ? ' INTEGER CHECK(' + k + ' IN (0,1))' : ' INTEGER')).join(',')}, payload BLOB NOT NULL CHECK(CASE WHEN typeof(payload)='blob' THEN kind='effectBlock' ELSE json_valid(payload) END),
 PRIMARY KEY(account_id,kind,entity_key)) WITHOUT ROWID;
 CREATE INDEX combat_lookup ON combat_states(kind,entity_key,account_id) WHERE kind='bullets';
 CREATE TABLE receipts(
 account_id INTEGER NOT NULL REFERENCES players(account_id) ON DELETE CASCADE,
 domain TEXT NOT NULL,source_key TEXT NOT NULL,ordinal INTEGER NOT NULL,payload BLOB NOT NULL CHECK(CASE WHEN typeof(payload)='blob' THEN domain IN ('breakBlock','recentBlock') ELSE json_valid(payload) END),
 from_revision INTEGER,to_revision INTEGER,batch_id TEXT,
 scope_key TEXT,epoch INTEGER,reward_lines TEXT CHECK(reward_lines IS NULL OR (json_valid(reward_lines) AND json_type(reward_lines)='array')),
 PRIMARY KEY(account_id,domain,source_key)) WITHOUT ROWID;
 CREATE TABLE player_extensions(
 account_id INTEGER NOT NULL REFERENCES players(account_id) ON DELETE CASCADE,
 namespace TEXT NOT NULL,source_key TEXT NOT NULL,ordinal INTEGER NOT NULL, exact_value TEXT,counter_value INTEGER CHECK(counter_value IS NULL OR exact_value IS NULL),
 owner TEXT,source_revision INTEGER,source_hash TEXT,codec_version INTEGER,updated_at_ms INTEGER,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(account_id,namespace,source_key)) WITHOUT ROWID;`)
    ensureLayoutColumns(db)
}
const columns = [
    ['kind', 'entity_key', ...attrs],
    ['domain', 'source_key'],
    ['namespace', 'source_key', 'exact_value'],
]
const actorFields = new Map([
    ['entities', combatColumns],
    ['vital', combatColumns],
    ['breakValues', breakFields],
    ['serverBreakLocks', { generation: 'generation', percent: 'break_percent' }],
    ['serverBreakCounts', { generation: 'generation', count: 'break_count' }],
    [
        'serverBreaks',
        {
            generation: 'generation',
            pack_id: 'pack_id',
            value: 'break_value',
            weak_state: 'weak_state',
            count: 'break_count',
        },
    ],
])
const columnLists = new Map(
    [...actorFields].map(([kind, cols]) => [kind, ['ordinal', 'payload', ...Object.values(cols)]]),
)
const actorSlots = new Map(
    [...actorFields].map(([kind, cols]) => [kind, new Map(Object.keys(cols).map((name, i) => [name, i + 2]))]),
)
function actorRow(kind, key, vector) {
    let chars = vector[1].length + key.length + 128
    for (let i = 2; i < vector.length; i++) {
        const v = vector[i]
        chars += typeof v === 'string' ? v.length : 8
    }
    return { kind, key, ordinal: vector[0], vector, chars }
}
// Reuse the SQL column order for hot updates. Missing fields must clear
// the old column even when a legacy value moves back into the payload.
function actorVector(kind, ordinal, value) {
    const cols = columnLists.get(kind),
        slots = actorSlots.get(kind)
    const vector = Array(cols.length).fill(null)
    vector[0] = ordinal
    let extra
    if (!object(value)) {
        if (kind === 'entities' || kind === 'vital') throw Error('Invalid v5 row: ' + kind)
        vector[1] = JSON.stringify(value)
        return vector
    }
    for (const name of Object.keys(value)) {
        const i = slots.get(name),
            v = value[name]
        if (i !== undefined && (textCols.has(cols[i]) ? typeof v === 'string' : Number.isSafeInteger(v))) vector[i] = v
        else (extra ??= Object.create(null))[name] = v
    }
    vector[1] = extra ? JSON.stringify(extra) : '{}'
    return vector
}
function readActor(row) {
    const value = row.vector[1] === '{}' ? {} : JSON.parse(row.vector[1])
    let i = 2
    for (const field in actorFields.get(row.kind)) {
        const v = row.vector[i++]
        if (v !== null) {
            if (!object(value) || Object.hasOwn(value, field)) throw Error('Conflicting combat column ' + field)
            value[field] = v
        }
    }
    return value
}
// Mutable JSON-only combat data stays encoded until a real read. These
// rows have no typed scalar side columns or borrowed immutable instances.
const encodedKinds = new Set([
    'bullets',
    'skills',
    'summons',
    'summonRequests',
    'hitSpRecovery',
    'hurt_receipts',
    'breakBlock',
    'recentBlock',
    'effectBlock',
])
function fields(kind, key) {
    if (kind === 'energySpec') return energyFields
    if (kind === 'taskFinishReceipts' || kind === 'taskAfterReceipts') return rewardFields
    if (kind.startsWith(cooldown)) return cooldownColumns
    if (kind.startsWith(presentation)) return displayColumns
    if (kind === 'ext.items' || kind === 'ext.battleMessageProgress.values') return { value: 'counter_value' }
    if (kind === 'actorRoot' && key === 'combatReportHighWaterMs') return { value: 'high_water_ms' }
    if (actorFields.has(kind)) return actorFields.get(kind)
    if (kind === 'petSp') return { value: 'sp' }
    if (kind === 'checkpoint' && Object.hasOwn(timers, key)) return { value: timers[key] }
    if (kind === 'energyRemainders') return { value: 'energy_remainder' }
    if (kind === 'energyNaturalRemainders') return { value: 'natural_remainder' }
    if (kind === 'ext.root' && key === 'playerDamageProgress') return { total: 'exact_value' }
    return receiptFields.get(kind)
}
function receiptChars(row) {
    return (
        (row.reward_lines?.length ?? 0) +
        (row.result?.length ?? 0) +
        (row.fingerprint?.length ?? 0) +
        (row.outcome?.length ?? 0)
    )
}
function split(kind, key, value) {
    const cols = fields(kind, key)
    if (cols === rewardFields)
        return Array.isArray(value) ? [{}, { reward_lines: JSON.stringify(value) }] : [{ value }, {}]
    if (!cols) return [value, {}]
    if (!cols.value && !object(value)) {
        if (receiptFields.has(kind)) return [value, {}]
        throw Error('Invalid v5 row: ' + kind)
    }
    const rest = cols.value ? { value } : { ...value },
        scalars = {}
    for (const name in cols) {
        const col = cols[name],
            v = rest[name]
        if (col === 'created_at_ms') {
            if (!Number.isSafeInteger(v) || !Number.isSafeInteger(v * 1000)) continue
            scalars[col] = v * 1000
        } else if (col === 'fingerprint') {
            // Gacha retries compare exactly these two request fields.
            if (!Number.isSafeInteger(v) || !Number.isSafeInteger(rest.count)) continue
            scalars[col] = JSON.stringify([v, rest.count])
            delete rest.count
        } else if (col === 'result') {
            if (!object(v)) continue
            scalars[col] = JSON.stringify(v)
        } else if (col === 'outcome') {
            if (typeof v !== 'string') continue
            scalars[col] = v
        } else if (
            textCols.has(col)
                ? typeof v === 'string'
                : flags.has(col)
                  ? typeof v === 'boolean'
                  : decimalColumns.has(col)
                    ? Number.isFinite(v)
                    : Number.isSafeInteger(v)
        ) {
            scalars[col] = flags.has(col) ? Number(v) : decimalColumns.has(col) ? String(v) : v
        } else continue
        delete rest[name]
    }
    return [rest, scalars]
}
function assemble(kind, key, row) {
    if (row.reward_lines != null) return JSON.parse(row.reward_lines)
    const value = JSON.parse(row.payload)
    const cols = fields(kind, key)
    if (cols)
        for (const [name, col] of Object.entries(cols)) {
            const v = row[col]
            if (v == null) continue
            if (col === 'fingerprint') {
                const pair = JSON.parse(v)
                if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger))
                    throw Error('Invalid gacha receipt fingerprint')
                assign(value, 'pool', pair[0])
                assign(value, 'count', pair[1])
            } else if (col === 'created_at_ms') {
                if (!Number.isSafeInteger(v) || v % 1000 !== 0) throw Error('Invalid receipt time')
                assign(value, name, v / 1000)
            } else if (col === 'result') assign(value, name, JSON.parse(v))
            else if (receiptFields.has(kind)) assign(value, name, v)
            else value[name] = flags.has(col) ? Boolean(v) : decimalColumns.has(col) ? Number(v) : v
        }
    return cols?.value ? value.value : value
}
// The worker compresses only bounded blocks. Text remains readable without
// negotiation; the zlib wrapper checks the checksum when reopening a save.
const receiptKinds = new Set(['breakBlock', 'recentBlock', 'effectBlock'])
const isBlock = (k) => k === 'breakBlock' || k === 'recentBlock' || k === 'effectBlock'
function storedPayload(kind, text) {
    if (!isBlock(kind) || text.length < 768 || text.length > 128 * 1024) return text
    const data = deflateSync(text, { level: 1 })
    return data.length < text.length ? data : text
}
const prefixes = new Map([
    ['ext.root', ''],
    ['ext.player', '/player'],
    ['ext.heroes', '/player/heros_info'],
    ['ext.world', '/world'],
])
// A JSON pointer identifies the owning field. Collection entries keep
// their independent source_key rather than duplicating each GUID here.
function extensionOwner(kind, key) {
    if (kind.startsWith(trackingDeaths)) return '/petTrackingDeaths/' + kind.slice(trackingDeaths.length)
    if (prefixes.has(kind)) return prefixes.get(kind) + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
    const path = byDomain.get(kind) ?? nestedDomain.get(kind)?.join('/')
    if (!path) throw Error('Unknown extension owner ' + kind)
    return '/' + path
}
// Translate already-produced SQL deltas to logical input domains. No old
// player snapshot, JSON signature or per-account historical row is retained.
export function requestChangeSources(changes) {
    if (!changes) return ['*']
    const paths = new Set(requestCoreSources(changes.core))
    for (let i = 0; i < (changes.position?.length ?? 0); i += 2) {
        const column = coords[changes.position[i]],
            key = Object.keys(location).find((key) => location[key] === column)
        paths.add(['x', 'y', 'z'].includes(key) ? 'world.pos' : key ? 'world.' + key : '*')
    }
    for (const [name] of changes.collections ?? []) paths.add(name)
    for (const [kind, key] of changes.rows ?? []) {
        if (dictionaries.has(kind)) paths.add('combat.' + kind)
        else if (kind === 'checkpoint') paths.add('combat.' + key)
        else if (kind === 'vital') paths.add('player.heros_info.battle_infos')
        else if (kind === 'actorRoot') paths.add(key)
        else if (kind === 'effectBlock') paths.add('combat.elements')
        else if (kind === 'breakBlock') paths.add('combat.serverBreakHurtReceipts')
        else if (kind === 'recentBlock') paths.add('combat.hurt_receipts')
        else if (kind.startsWith(cooldown)) paths.add('combat.heroCooldowns')
        else if (kind.startsWith(presentation)) paths.add('combatEnemyPresentations')
        else {
            try {
                paths.add(
                    extensionOwner(kind, key).slice(1).replaceAll('/', '.').replaceAll('~1', '/').replaceAll('~0', '~'),
                )
            } catch {
                paths.add('*')
            }
        }
    }
    return [...paths]
}
export function changeWriter(db) {
    const { update, saveHeader } = columnWriter(db)
    const saveCollections = collectionWriter(db, update)
    // A fixed set of masks: clear old columns even if the new wire value is absent.
    const statements = new Map()
    const removals = domains.map((table, i) =>
        db.prepare(
            'DELETE FROM ' + table + ' WHERE account_id=? AND ' + columns[i][0] + '=? AND ' + columns[i][1] + '=?',
        ),
    )
    function statement(i, kind, key) {
        const shape = fields(kind, key)
        const mask = taskKeys.has(kind)
            ? kind
            : shape === displayColumns
              ? presentation
              : shape === cooldownColumns
                ? cooldown
                : (shape?.value ?? (shape ? kind : i))
        if (statements.has(mask)) return statements.get(mask)
        const values = Object.values(shape ?? {})
        if (shape === displayColumns) values.push('map_id')
        if (shape === cooldownColumns) values.push('hero_guid')
        if (taskKeys.has(kind)) values.push('scope_key', 'epoch')
        if (i === 2) values.push('owner', 'generation', 'codec_version', 'updated_at_ms')
        const names = ['account_id', ...columns[i].slice(0, 2), 'ordinal', 'payload', ...values]
        const sql = db.prepare(
            'INSERT INTO ' +
                domains[i] +
                '(' +
                names +
                ') VALUES(' +
                names.map(() => '?') +
                ') ON CONFLICT(' +
                names.slice(0, 3) +
                ') DO UPDATE SET ' +
                names.slice(3).map((n) => n + '=excluded.' + n),
        )
        const stmt = { sql, values }
        statements.set(mask, stmt)
        return stmt
    }
    // Inserts and offline migration already own the player row.
    function write(id, changes, generation = 0) {
        update('players', coreColumns, changes.core, 'account_id=?', id)
        update('players', coords, changes.position, 'account_id=?', id)
        children(id, changes, generation)
    }
    write.save = (id, revision, snap) => {
        if (!saveHeader(id, revision, snap, coords)) return false
        children(id, snap.changes, revision + 1)
        return true
    }
    return write
    function children(id, changes, generation) {
        saveCollections(id, changes.collections)
        for (const [kind, key, ordinal, payload, scalars] of changes.rows) {
            const i = tableFor(kind)
            if (ordinal === -1) removals[i].run(id, kind, key)
            else if (ordinal === -2)
                update(
                    'combat_states',
                    columnLists.get(kind),
                    payload,
                    'account_id=? AND kind=? AND entity_key=?',
                    id,
                    kind,
                    key,
                )
            else {
                const { sql, values } = statement(i, kind, key)
                const data =
                    i === 2
                        ? {
                              ...scalars,
                              owner: extensionOwner(kind, key),
                              generation,
                              codec_version: 5,
                              updated_at_ms: Date.now(),
                          }
                        : taskKeys.has(kind)
                          ? { ...scalars, ...taskScope(kind, key) }
                          : scalars
                sql.run(id, kind, key, ordinal, storedPayload(kind, payload), ...values.map((k) => data[k] ?? null))
            }
        }
    }
}
function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const item of Object.values(value)) freeze(item)
        Object.freeze(value)
    }
    return value
}

// Preserve insertion order for bounded receipt eviction. A block is the
// persistence unit, never the deduplication window or a replacement for ranges.
function receiptBlocks(emit, kind, values, previous, tails) {
    const effects = kind === 'effectBlock',
        held = effects && heldEffects(values)
    const native = kind === 'breakBlock' && values instanceof BreakReceiptSnapshot
    const keys = native ? values.keys : Object.keys(values)
    if (!keys.length) return
    let block = [],
        index = 0,
        capacity = effects ? 24 : 64
    // Sliding receipts lose a prefix. Align the surviving suffix with its
    // old last block so a single eviction doesn't rewrite every full block.
    // Reuse surviving effect boundaries after deletion. Merge small fragments
    // rather than growing a new block on every eviction.
    const starts = effects ? (tails.effectBlock = []) : null
    const prior = !effects && previous[kind]
    if (prior) {
        const tail = prior.pairs ?? (prior.encoded ? JSON.parse(prior.encoded) : null)
        const end = keys.lastIndexOf(tail ? tail.at(-1)?.[0] : prior.last) + 1
        const before = Math.max(0, end - (tail ? tail.length : prior.size))
        const first = prior.ordinal - Math.ceil(before / 64)
        if (end && first >= 0 && Number.isSafeInteger(first + keys.length)) {
            index = first
            capacity = before % 64 || 64
        }
    }
    for (const key of keys) {
        if (
            block.length === capacity ||
            (effects &&
                block.length &&
                (block[0][1]?.tar_id !== values[key]?.tar_id ||
                    (block.length >= 12 && previous.effectBlock?.[index + 1] === key)))
        ) {
            emit(kind, String(index), block, index, held)
            index++
            block = []
            if (!effects) capacity = 64
        }
        if (effects && !block.length) starts.push(key)
        block.push([key, native ? true : values[key]])
    }
    emit(kind, String(index), block, index, held)
    if (!effects) tails[kind] = { ordinal: index, last: keys.at(-1), size: block.length }
}

// Copy only the shape of moved containers. JSON represents absent vs empty
// collections exactly. No config lookup, rewards, or login logic on migration.
function project(state, emit, collect, previous, tails, keep, carry) {
    const head = {},
        position = coords.map(() => null)
    for (const [k, v] of Object.entries(state)) {
        if (carry?.root(k, head)) continue
        if (['chatWorldRoom', 'cultRankProgress', 'schema', 'starterProfile'].includes(k)) head[k] = v
        else if (k === 'player' && object(v)) {
            head.player = {}
            for (const [name, x] of Object.entries(v)) {
                if (name === 'basic_info') head.player[name] = x
                else if (name === 'heros_info' && object(x)) {
                    head.player.heros_info = {}
                    for (const [field, value] of Object.entries(x)) {
                        if (field === 'battle_infos' && Array.isArray(value)) {
                            if (carry?.field('vital', field, value, head.player.heros_info)) continue
                            head.player.heros_info.battle_infos = []
                            const ids = new Set()
                            for (const [i, actor] of value.entries()) {
                                const key = String(actor.hero_id)
                                if (!/^\d+$/.test(key) || ids.has(key)) throw Error('Invalid or duplicate battle hero')
                                ids.add(key)
                                emit('vital', key, actor, i)
                            }
                            carry?.done('vital', head.player.heros_info)
                        } else emit('ext.heroes', field, value)
                    }
                } else emit('ext.player', name, x)
            }
        } else if (k === 'world' && object(v)) {
            const world = (head.world = {})
            for (const [name, x] of Object.entries(v)) {
                if (name === 'pos' && object(x)) {
                    world.pos = { ...x }
                    for (const axis of ['x', 'y', 'z'])
                        if (Number.isSafeInteger(x[axis])) {
                            position[coords.indexOf(location[axis])] = x[axis]
                            delete world.pos[axis]
                        }
                } else if (
                    Object.hasOwn(location, name) &&
                    !['x', 'y', 'z'].includes(name) &&
                    (location[name].endsWith('_guid') ? typeof x === 'string' : Number.isSafeInteger(x))
                ) {
                    position[coords.indexOf(location[name])] = x
                } else emit('ext.world', name, x)
            }
        } else if (k === 'combat' && object(v)) {
            const combat = (head.combat = {})
            for (const [name, x] of Object.entries(v)) {
                if (name === 'breakDamageElements' || carry?.field('combat', name, x, combat)) continue
                if (name === 'energySpecs' && object(x) && (isEnergySnapshot(x) || Object.values(x).every(object))) {
                    combat[name] = {}
                    collect('energySpec', x)
                } else if (dictionaries.has(name) && object(x)) {
                    combat[name] = {}
                    if (name === 'heroCooldowns' && object(x.actors)) {
                        const shell = { actors: {} },
                            { actors } = shell
                        if (!carry?.field('cooldowns', 'actors', x.actors, shell)) {
                            for (const [guid, skills] of Object.entries(x.actors)) {
                                if (!object(skills)) throw Error('Malformed stored cooldowns')
                                assign(actors, guid, {})
                                collect(cooldown + guid, skills)
                            }
                            carry?.done('cooldowns', shell)
                        }
                        for (const key of Object.keys(x)) emit(name, key, key === 'actors' ? shell.actors : x[key])
                    } else if (name === 'elements') receiptBlocks(emit, 'effectBlock', x, previous, tails)
                    else if (name === 'serverBreakHurtReceipts') receiptBlocks(emit, 'breakBlock', x, previous, tails)
                    else if (!keep?.(name, x)) for (const key of Object.keys(x)) emit(name, key, x[key])
                } else if (name === 'hurt_receipts' && object(x?.receipt?.recent)) {
                    const { recent, ...other } = x.receipt
                    emit('hurt_receipts', '', { ...x, receipt: { ...other, recent: {} } })
                    receiptBlocks(emit, 'recentBlock', recent, previous, tails)
                } else emit('checkpoint', name, x)
                carry?.done('combat', combat)
            }
        } else if (businessReceipts.has(k) && (object(v) || Array.isArray(v))) {
            head[k] = Array.isArray(v) ? [] : {}
            collect(k, v)
        } else if ((k === 'combatEnemyPresentations' || k === 'petTrackingDeaths') && object(v)) {
            const maps = (head[k] = {})
            for (const map of Object.keys(v)) {
                const lazy =
                    k === 'combatEnemyPresentations' && unopenedMaps.get(Object.getOwnPropertyDescriptor(v, map)?.get)
                const actors = lazy || v[map]
                if (!object(actors) || !/^\d+$/.test(map) || !Number.isSafeInteger(Number(map))) {
                    if (k === 'petTrackingDeaths') {
                        assign(maps, map, actors)
                        continue
                    }
                    throw Error('Invalid enemy presentation map')
                }
                assign(maps, map, {})
                collect((k === 'petTrackingDeaths' ? trackingDeaths : presentation) + map, actors, !!lazy)
            }
        } else if (k === 'mail' && Array.isArray(v)) {
            head.mail = []
            collect(mailDomain, v)
        } else if (byRoot.has(k) && (object(v) || Array.isArray(v))) {
            head[k] = Array.isArray(v) ? [] : {}
            collect(byRoot.get(k), v)
        } else if (actorRoots.has(k)) emit('actorRoot', k, v)
        else if (nested.has(k) && object(v)) {
            const shell = { ...v }
            for (const field of nested.get(k))
                if (object(v[field]) || Array.isArray(v[field])) {
                    shell[field] = Array.isArray(v[field]) ? [] : {}
                    collect(namespace(k, field), v[field])
                }
            emit('ext.root', k, shell)
        } else emit('ext.root', k, v)
        carry?.done('', head)
    }
    return { head, position }
}
function assign(target, key, value) {
    if (!target || Object.hasOwn(target, key)) throw Error('Invalid v5 player field ' + key)
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}
// The pair arrays are internal to the storage index. Only primitive values
// can be copied out of them without retaining a mutable transaction object.
function encodedRow(kind, key, ordinal, encoded, block) {
    const chars = encoded.length + key.length + 128
    if (kind === 'breakBlock' || kind === 'recentBlock') {
        const pairs = block ?? JSON.parse(encoded)
        if (
            Array.isArray(pairs) &&
            pairs.length <= 64 &&
            pairs.every(
                (p) => Array.isArray(p) && typeof p[0] === 'string' && (p[1] === true || typeof p[1] === 'string'),
            )
        )
            return { kind, key, ordinal, pairs, chars: chars + pairs.length * 48 }
    }
    return { kind, key, ordinal, encoded, chars }
}
function samePairs(a, b) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false
    return true
}
function restoreRow(state, kind, key, value) {
    switch (kind) {
        case 'actorRoot':
            if (!actorRoots.has(key)) throw Error('Invalid actor root')
            return assign(state, key, value)
        case 'ext.root':
            return assign(state, key, value)
        case 'ext.player':
            return assign(state.player, key, value)
        case 'ext.heroes':
            return assign(state.player.heros_info, key, value)
        case 'ext.world':
            return assign(state.world, key, value)
        case 'vital':
            return state.player.heros_info.battle_infos.push(value)
        case 'checkpoint':
            return assign(state.combat, key, value)
        case 'hurt_receipts':
            return assign(state.combat, kind, value)
        case 'effectBlock':
        case 'breakBlock':
        case 'recentBlock': {
            const target =
                kind === 'effectBlock'
                    ? state.combat.elements
                    : kind === 'breakBlock'
                      ? state.combat.serverBreakHurtReceipts
                      : state.combat.hurt_receipts.receipt.recent
            if (!Array.isArray(value) || value.length > 64) throw Error('Invalid receipt block')
            for (const [id, record] of value) {
                if (typeof id === 'string' && id !== '__proto__' && !Object.hasOwn(target, id)) target[id] = record
                else assign(target, id, record)
            }
            return
        }
        case 'recent':
            return assign(state.combat.hurt_receipts.receipt.recent, key, value)
        default:
            if (!dictionaries.has(kind)) throw Error('Unknown combat domain ' + kind)
            assign(state.combat[kind], key, value)
    }
}
// The resident index contains only published rows. The next index is private
// until the matching account revision commits. An evicted index can be rebuilt.
const maxChars = 8 * 1024 * 1024
const same = (a, b) => a === b || equalData(a, b)
function entry(kind, key, value, ordinal, chars) {
    const shared =
        (kind === 'checkpoint' && key === 'energySpecs') ||
        (kind === 'ext.root' && cold.has(key)) ||
        (kind === 'ext.player' && ['sbag_infos', 'soulessence_infos'].includes(key))
    return { kind, key, ordinal, chars, value: shared ? freeze(value) : value, shared }
}
// The two append-only admission domains use the same generic row codec as
// full saves. Future vector/encoded layouts conservatively use the full plan.
function presenceRow(kind, key, value, ordinal, changes) {
    if (actorFields.has(kind) || encodedKinds.has(kind)) return
    const [rest, columns] = split(kind, key, value),
        payload = JSON.stringify(rest)
    if (payload === undefined) return
    changes.push([kind, key, ordinal, payload, columns])
    const data =
        payload === '{}' && ['number', 'boolean', 'string'].includes(typeof value)
            ? value
            : assemble(kind, key, { payload, ...columns })
    return entry(kind, key, data, ordinal, payload.length + key.length + 128)
}
function restoredValue(row, borrow, local) {
    if (row.pairs) return row.pairs
    if (row.vector) return readActor(row)
    if (row.encoded) return JSON.parse(row.encoded)
    const { value, kind, key } = row
    if ((borrow && row.shared) || value === null || typeof value !== 'object') return value
    // Only the local draft detaches these branches on first access. Nested
    // domains still need mutable parents while the remaining rows hydrate.
    if (borrow && local && (kind === 'enemyActivations' || (kind === 'ext.root' && !nested.has(key))))
        return freeze(value)
    return structuredClone(value)
}
// Immutable per-domain rows retain their SQL ordinal. A mutable draft
// can never be retained by identity, even after a successful flush.
// Do not coerce uint64 GUIDs to numbers. Retain malformed or duplicate
// legacy entries by position so the mail service can still diagnose them.
function mailKey(mail, slot, rows) {
    const id = mail?.guid,
        key = String(id)
    return (typeof id === 'string' || Number.isSafeInteger(id)) &&
        /^[1-9]\d{0,19}$/.test(key) &&
        BigInt(key) <= 0xffffffffffffffffn &&
        !rows.has(key)
        ? key
        : '@' + slot
}
function groupRow(group, key, ordinal, value, chars) {
    if (group.rows.has(key)) throw Error('Invalid v5 player field ' + key)
    group.rows.set(key, { ordinal, value, chars })
    group.chars += chars
    if (Array.isArray(group.value)) group.value.push(value)
    else group.value[key] = value
}
const groupedDomain = (kind) =>
    byDomain.has(kind) ||
    kind.startsWith(trackingDeaths) ||
    businessReceipts.has(kind) ||
    kind.startsWith(presentation) ||
    kind.startsWith(cooldown) ||
    nestedDomain.has(kind)
function emptyGroup(kind) {
    return { rows: new Map(), value: kind === mailDomain ? [] : Object.create(null), chars: 0 }
}
function readGroup(kind) {
    const rows = new Map()
    return {
        rows,
        chars: 0,
        pending: true,
        get value() {
            this.source?.open?.()
            const result = emptyGroup(kind)
            for (const [key, row] of rows) {
                const item = row.decoded ?? freeze(assemble(kind, key, row))
                if (kind === mailDomain && mailKey(item, result.rows.size, result.rows) !== key)
                    throw Error('Invalid stored mail identity')
                groupRow(result, key, row.ordinal, item, row.chars)
                if (kind.startsWith(presentation)) this.nextOrdinal = row.ordinal + 1
            }
            sealCollection(result.value)
            if (kind.startsWith(cooldown) || kind.startsWith(presentation)) publishRows(result.value)
            this.rows = result.rows
            this.pending = false
            Object.defineProperty(this, 'value', { value: result.value })
            return result.value
        },
    }
}
function groupSize(groups) {
    let count = 0
    for (const g of groups.values()) count += g.count ?? g.rows.size
    return count
}
// Only typed map slices can defer expansion. Legacy extensions still go
// through the full validator before accepting the login.
function typedDisplay(kind, map, rows, p) {
    let chars = 0
    for (const r of rows) {
        if (r[p.map_id] !== map) throw Error('Presentation map mismatch')
        if (r[p.payload] !== '{}' || r[p.runtime_epoch] === null || r[p.pack_id] === null) return
        chars += 130 + r[p.entity_key].length
    }
    return displaySlice(kind, rows.length, chars, p, () => rows)
}
function displaySlice(kind, count, chars, p, read) {
    const group = {
        count,
        chars,
        pending: true,
        get rows() {
            return open().rows
        },
        get value() {
            return open().value
        },
    }
    function open() {
        const result = emptyGroup(kind)
        for (const r of inOrder(read(), p.ordinal)) {
            const key = r[p.entity_key]
            const actor = Object.freeze({ runtimeEpoch: r[p.runtime_epoch], pack_id: r[p.pack_id] })
            groupRow(result, key, r[p.ordinal], actor, key.length + 130)
            group.nextOrdinal = r[p.ordinal] + 1
        }
        sealCollection(result.value)
        publishRows(result.value)
        Object.defineProperties(group, { rows: { value: result.rows }, value: { value: result.value } })
        group.pending = false
        return result
    }
    return group
}
// One query covers a cross-map search. The map names are fixed at login:
// a newly created map must never join an older borrowed snapshot.
function remoteDisplays(index, heads, stmt, p) {
    const { accountId } = index
    const keys = JSON.stringify(heads.map((h) => h.kind))
    const slices = new Map()
    const source = {
        revision: index.revision,
        open() {
            const rows = stmt.all(accountId, keys, accountId, source.revision)
            const byMap = Map.groupBy(rows, (row) => row[p.kind])
            for (const { kind, n } of heads)
                if (byMap.get(kind)?.length !== n) throw Error('Stale enemy presentation history')
            for (const [kind, rows] of byMap) slices.set(kind, rows)
            source.open = undefined
        },
    }
    index.remote = source
    for (const { kind, n, chars } of heads) {
        index.chars += chars
        index.groups.set(
            kind,
            displaySlice(kind, n, chars, p, () => {
                source.open?.()
                const rows = slices.get(kind)
                slices.delete(kind)
                return rows
            }),
        )
    }
}
// Keep lazy branches closed. Copy descriptors directly rather than building
// and then normalizing a second full dictionary of property descriptors.
export function copySceneRoot(source) {
    const next = {}
    for (const key of Reflect.ownKeys(source))
        Object.defineProperty(next, key, Object.getOwnPropertyDescriptor(source, key))
    return next
}
function deferDisplay(parent, name, group, borrow) {
    function replace(value) {
        Object.defineProperty(this, name, { value, writable: true, enumerable: true, configurable: true })
        return value
    }
    function get() {
        return borrow ? group.value : replace.call(this, copyDecoded(group.value))
    }
    unopenedMaps.set(get, group)
    Object.defineProperty(parent, name, { get, set: replace, configurable: true, enumerable: true })
}
function packGroup(kind, input, old, changes) {
    if (kind === mailHistory && old?.history === input) return old
    if (old?.value === input || (old?.list && old.list === input)) return old
    const sealed = kind === 'energySpec' && isEnergySnapshot(input)
    const skill = kind.startsWith(cooldown)
    const display = kind.startsWith(presentation)
    const dirty = (skill || (display && old?.nextOrdinal !== undefined)) && old && changedRows(old.value, input)
    const group = dirty ? { rows: new Map(old.rows), value: input, chars: old.chars } : emptyGroup(kind)
    let ordinal = 0
    let next = old?.nextOrdinal
    for (const position of dirty || (kind === mailDomain ? input.keys() : Object.keys(input))) {
        const value = kind === mailDomain ? (input[position] ?? null) : input[position]
        if (value === undefined) continue
        const key = kind === mailDomain ? mailKey(value, group.rows.size, group.rows) : position
        const prior = old?.rows.get(key)
        if (dirty) ordinal = prior ? prior.ordinal : next++
        if (prior && prior.ordinal >= ordinal && same(value, prior.value)) {
            if (dirty) continue
            group.rows.set(key, prior)
            group.chars += prior.chars
            if (kind === mailDomain) group.value.push(prior.value)
            else group.value[key] = prior.value
            ordinal = prior.ordinal + 1
        } else {
            const [rest, scalars] = split(kind, key, value)
            const payload = JSON.stringify(rest)
            if (payload === undefined) continue
            if (kind.startsWith(presentation)) scalars.map_id = Number(kind.slice(presentation.length))
            if (skill) scalars.hero_guid = kind.slice(cooldown.length)
            changes.push([kind, key, ordinal, payload, scalars])
            const chars = payload.length + key.length + 128 + receiptChars(scalars)
            if (dirty) {
                group.rows.set(key, { ordinal, value, chars })
                group.chars += chars - (prior?.chars ?? 0)
                continue
            }
            groupRow(
                group,
                key,
                ordinal++,
                sealed ? value : freeze(assemble(kind, key, { payload, ...scalars })),
                chars,
            )
        }
    }
    if (display) group.nextOrdinal = dirty ? next : ordinal
    if (dirty) return group
    if (old) for (const key of old.rows.keys()) if (!group.rows.has(key)) changes.push([kind, key, -1])
    if (sealed) group.value = input
    else sealCollection(group.value)
    if (skill || display) publishRows(group.value)
    return group
}
const rowKey = (kind, key) => kind + '\0' + key
// A list is stored by position. Lend the committed rows back as the list they
// came from, unless it had holes the stored rows cannot represent.
function groupList(group, length) {
    if (!group.list) {
        const keys = Object.keys(group.value)
        if (!keys.every((key, i) => key === String(i))) return
        group.list = Object.freeze(Object.values(group.value))
    }
    return group.list.length === length ? group.list : undefined
}
// Enemy history grows with every defeated group, and each writer replaces both
// the dictionary and the changed record. Remember the exact rows a sealed
// dictionary was stored as, so that a save need not compare it again.
const replacedOnly = new Set(['enemyActivations', 'enemyTerminals'])
const storedRows = new WeakMap()
// Reading a history that is kept in blocks would flatten it.
function heldMap(combat, name) {
    const field = Object.getOwnPropertyDescriptor(combat, name)
    return !!field && (!!field.get || object(field.value))
}
// The fields both have follow each other in the same order, new ones come last.
function sameOrder(before, after) {
    const kept = Object.keys(before).filter((key) => Object.hasOwn(after, key)),
        keys = Object.keys(after)
    return kept.every((key, i) => key === keys[i])
}
// Saved with the connection as long as they can be derived again.
export const derivedCombat = new Set(['energySpecs', 'energyActorKey'])
// Kept for this connection only; the store decides whether that applies.
export const sessionCombat = new Set(
    'summonRequests hurt_receipts hitSpRecovery energyTrace nearDeathReports kiboDuelTreeReport'.split(' '),
)
const connectionOnly = new Set([...derivedCombat, ...sessionCombat, 'breakDamageElements'])
// Encode one row against the previous revision, keeping its position while no
// earlier row of its kind (`order`) moved past it. Undefined stores nothing.
function encodeRow(previous, changes, order, k, kind, key, value, ordinal, held) {
    if (value === undefined) return
    const old = previous.rows.get(k)
    if (ordinal === undefined) {
        const min = order.get(kind) ?? 0
        if (previous.partial) {
            ordinal = old?.ordinal
            if (ordinal === undefined) {
                let next = order.get(kind)
                if (next === undefined) {
                    next = 0
                    for (const row of previous.ordinalSource.values())
                        if (row.kind === kind) next = Math.max(next, row.ordinal + 1)
                }
                ordinal = next
            }
        } else ordinal = old && old.ordinal >= min ? old.ordinal : min
        if (!previous.partial || !old) order.set(kind, ordinal + 1)
    }
    let row = old
    if (actorFields.has(kind)) {
        const vector = actorVector(kind, ordinal, value)
        if (old) {
            const diff = coreDelta(old.vector, vector)
            if (diff.length) {
                changes.push([kind, key, -2, diff])
                row = actorRow(kind, key, vector)
            }
        } else {
            const data = {},
                cols = columnLists.get(kind)
            for (let i = 2; i < cols.length; i++) if (vector[i] !== null) data[cols[i]] = vector[i]
            changes.push([kind, key, ordinal, vector[1], data])
            row = actorRow(kind, key, vector)
        }
    } else if (encodedKinds.has(kind)) {
        if (held && old?.ordinal === ordinal && sameRecords(old, value)) row = old
        else if (!old?.pairs || old.ordinal !== ordinal || !samePairs(old.pairs, value)) {
            const encoded = JSON.stringify(value)
            if (encoded === undefined) return
            if (old?.ordinal !== ordinal || old.encoded !== encoded) {
                changes.push([kind, key, ordinal, encoded, {}])
                row = encodedRow(kind, key, ordinal, encoded, value)
            }
            if (held) encodedFrom.set(row, freeze(value).flat())
        }
    } else if (!old || old.ordinal !== ordinal || !same(old.value, value)) {
        const [rest, columns] = split(kind, key, value)
        const payload = JSON.stringify(rest)
        if (payload === undefined) return
        changes.push([kind, key, ordinal, payload, columns])
        const data =
            payload === '{}' && (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string')
                ? value
                : assemble(kind, key, { payload, ...columns })
        row = entry(kind, key, data, ordinal, payload.length + key.length + 128)
    }
    return row
}
const bagItems = 'player.sbag_infos.items'
const walletFields = new Set(['basic_info', 'attr_infos', 'sbag_infos'])
// Columns of their own. A new map also changes how the battle is stored.
const positionFields = new Set(['pos', 'angle', 'area_id', 'point_id'])
const isLocated = (name) => Object.hasOwn(location, name) || isCoreField(name, 'world')
// These decide how the rest of the battle is stored.
const wholeCombat = new Set(['energyModel', 'npcDuel', 'runtimeEpoch', 'summonSession'])
// Roots whose stored form also depends on other roots, or is split further.
const linkedRoots = new Set(['player', 'world', 'combat', 'gacha', 'ornaments', 'starterProfile'])
// A block of the very records a row was encoded from needs no second encoding.
const encodedFrom = new WeakMap()
function sameRecords(row, block) {
    const records = encodedFrom.get(row)
    if (records?.length !== block.length * 2) return false
    for (let i = 0; i < block.length; i++)
        if (records[i * 2] !== block[i][0] || records[i * 2 + 1] !== block[i][1]) return false
    return true
}
function requestParts(path) {
    const parts = path.split('.')
    if (parts.some((key) => !key || ['__proto__', 'prototype', 'constructor'].includes(key)))
        throw Error('Invalid request state path')
    return parts
}
function requestPath(state, path) {
    for (const key of requestParts(path)) {
        if (!state || !Object.hasOwn(state, key)) return
        state = state[key]
    }
    return state
}
function putRequestPath(state, path, value) {
    const parts = requestParts(path),
        leaf = parts.pop()
    for (const key of parts) {
        if (!Object.hasOwn(state, key)) state[key] = {}
        state = state[key]
    }
    if (value === undefined) delete state[leaf]
    else Object.defineProperty(state, leaf, { value, writable: true, configurable: true, enumerable: true })
}
export class CombatLayout {
    #collections
    #layouts
    #presenceLayouts
    #idleLayouts
    #calendarLayouts
    #readIndex
    #cache = new Map()
    #online = new Map()
    #pinned
    constructor(db, pinned) {
        checkStorageKeys(db)
        this.#readIndex = db.transaction((id, revision, eager) => this.#loadIndex(id, revision, eager))
        this.#pinned = pinned
        this.db = db
        this.write = changeWriter(db)
        this.rankReader = rankReader(db)
        this.#layouts = writableLayouts(db, !!this.rankReader)
        this.#presenceLayouts = new Map([...this.#layouts].filter(([, spec]) => spec.path[0] === 'worldObjectAoi'))
        this.#idleLayouts = new Map([...this.#presenceLayouts, ['home', this.#layouts.get('home')]])
        this.#calendarLayouts = new Map(
            [...this.#layouts].filter(([name]) =>
                [
                    'worldObjectAoi',
                    'worldObjectAoi.agents',
                    'worldObjects',
                    'worldDailyCollectionClock',
                    'battlePass',
                    'battlePass.seasons',
                ].includes(name),
            ),
        )
        this.select = db.prepare(`SELECT revision,${coords},${storedCoreColumns(db)} FROM players WHERE account_id=?`)
        // Historical presentation rows only use two actor fields. Avoid
        // copying all HP, charge, clock and energy columns for every map.
        const displayFilter = `kind GLOB '${presentation}*'`
        const filter = [' AND NOT ' + displayFilter, " AND domain<>'@commit'", " AND namespace<>'@migration'"]
        function reader(i, select, where) {
            const stmt = db.prepare(`SELECT ${select} FROM ${domains[i]} WHERE account_id=?${where} ORDER BY 1`).raw()
            const positions = Object.fromEntries(stmt.columns().map(({ name }, p) => [name, p]))
            return { i, stmt, positions }
        }
        this.readers = domains.map((_, i) => {
            // Earlier read-only snapshots may predate typed Break and receipt columns.
            const select = [...columns[i], 'ordinal', 'payload']
            if (i === 0) {
                const present = new Set(db.prepare("SELECT name FROM pragma_table_info('combat_states')").pluck().all())
                for (const name of Object.keys(breakColumns))
                    if (!present.has(name)) select.splice(select.indexOf(name), 1)
            }
            if (i === 1) {
                const present = new Set(db.prepare("SELECT name FROM pragma_table_info('receipts')").pluck().all())
                const optional = new Set([rewardFields, ...receiptFields.values()].flatMap(Object.values))
                for (const name of optional) if (present.has(name)) select.push(name)
            }
            if (i === 2) {
                select.push(
                    'owner',
                    'counter_value',
                    `CASE WHEN namespace='${mailHistory}' THEN ${mailVersion} END AS mail_version`,
                )
                if (pinned) {
                    this.withoutHistory = reader(i, select, filter[i] + ` AND namespace<>'${mailHistory}'`)
                    // Source keys are unique. Matching every ordinal to its
                    // canonical key and both endpoints proves dense order.
                    this.mailHeads = db.prepare(`SELECT count(*) AS n,sum(${mailSize}) AS chars
                        FROM player_extensions INDEXED BY mail_history_page
                        WHERE account_id=? AND namespace='${mailHistory}'
                        HAVING count(*)>0 AND min(ordinal)=0 AND max(ordinal)=count(*)-1 AND
                        min(${denseMail})=1`)
                    this.mailBodies = historyBodyReader(db, mailHistory)
                }
            }
            return reader(i, select, filter[i])
        })
        const display = ['kind', 'entity_key', 'ordinal', 'payload', 'map_id', ...Object.values(displayColumns)]
        this.allDisplays = reader(0, display, ' AND ' + displayFilter)
        this.readers.push(this.allDisplays)
        if (pinned) {
            this.displayHeads = db.prepare(`SELECT kind,count(*) AS n,sum(130+length(entity_key)) AS chars,
                count(map_id) AS located,min(map_id) AS lo,max(map_id) AS hi,
                min(payload='{}' AND runtime_epoch IS NOT NULL AND pack_id IS NOT NULL) AS typed
                FROM combat_states WHERE account_id=? AND ${displayFilter} AND kind<>? GROUP BY kind`)
            this.localDisplays = db.prepare(`SELECT ${display} FROM combat_states WHERE account_id=? AND kind=?`).raw()
            this.remoteDisplays = db
                .prepare(
                    `SELECT ${display} FROM combat_states WHERE account_id=? AND kind IN (SELECT value FROM json_each(?))
                AND (SELECT revision FROM players WHERE account_id=?)=?`,
                )
                .raw()
        }
    }
    setOnline(id, online) {
        if (!online) {
            const index = this.#online.get(id)
            this.#online.delete(id)
            // An unsaved last state still has to be compared with these rows.
            // Reading them back takes longer than any request of the session.
            if (index && this.#pinned?.(id)) this.publish(id, index.revision, { ...index, session: undefined })
        } else if (!this.#online.has(id)) {
            this.#online.set(id, this.#cache.get(id))
            this.#cache.delete(id)
        }
    }
    onlineRow(id) {
        return this.#online.get(id)?.header
    }
    onlineIndex(id) {
        return this.#online.get(id)
    }
    // `state` was packed into `index`, so both describe the same save. Return a
    // shallow view of it that carries the index's own immutable collections and
    // rows. Later requests then recognise untouched data by identity.
    adopt(state, index) {
        const draft = new SharedDraft(state)
        adoptCollections(draft, index, freeze)
        for (const [kind, group] of index.groups) {
            // Combat keeps its own block journals; its fields stay as they are.
            if (group.pending || kind === mailHistory || kind === 'energySpec' || kind === 'gacha.draw') continue
            if (kind.startsWith(cooldown)) continue
            const pair = nestedDomain.get(kind)
            const path = kind.startsWith(trackingDeaths)
                ? ['petTrackingDeaths', kind.slice(trackingDeaths.length)]
                : kind.startsWith(presentation)
                  ? ['combatEnemyPresentations', kind.slice(presentation.length)]
                  : (pair ?? [byDomain.get(kind) ?? kind])
            const current = Array.isArray(group.value) ? undefined : draft.peek(path)
            const value = Array.isArray(current) ? groupList(group, current.length) : group.value
            if (value) draft.share(path, value)
        }
        // A root row omits children that are stored separately.
        for (const { kind, key, value } of index.rows.values())
            if (kind === 'ext.root' && !nested.has(key) && !collectionParents.has(key) && object(value))
                draft.share([key], freeze(value))
        return draft.state
    }
    // Rebind only the two branches owned by packPresence. No mutable handler
    // reference or chain of older player generations is kept alive.
    presenceView(source, index, calendar = false) {
        const next = copySceneRoot(source)
        const groups = index.collections
        next.worldObjectAoi = {
            ...groups.get('worldObjectAoi').value.head,
            agents: groups.get('worldObjectAoi.agents').value,
        }
        if (source.combatEnemyPresentations) {
            const maps = {}
            for (const map of Object.keys(source.combatEnemyPresentations))
                deferDisplay(maps, map, index.groups.get(presentation + map), true)
            next.combatEnemyPresentations = Object.freeze(maps)
        }
        if (calendar) {
            for (const name of ['worldObjects', 'worldDailyCollectionClock']) {
                const group = groups.get(name)
                if (group) next[name] = collectionView(name, group, freeze)
            }
            const pass = groups.get('battlePass')
            if (pass) {
                next.battlePass = {
                    ...collectionView('battlePass', pass, freeze),
                    ...(groups.has('battlePass.seasons')
                        ? { seasons: collectionView('battlePass.seasons', groups.get('battlePass.seasons'), freeze) }
                        : {}),
                }
                Object.freeze(next.battlePass)
            }
        }
        return next
    }
    // The cumulative delta is relative to the durable index, not to the last
    // acknowledged packet. Only new, live world admissions can join a batch.
    sceneView(source, previous, { index, changes }) {
        if (
            !index.header ||
            index.chars + index.header.state.length > maxChars ||
            !source.worldObjectAoi ||
            !index.collections.has('worldObjectAoi.agents')
        )
            return
        if (index.header.state !== previous.header.state) {
            const a = JSON.parse(previous.header.state),
                b = JSON.parse(index.header.state)
            a.__v5Rows = b.__v5Rows
            a.__collections['worldObjectAoi.agents'] = b.__collections['worldObjectAoi.agents']
            if (!same(a, b)) return
        }
        const next = this.presenceView(source, index)
        let added = 0
        for (const [kind, key, ordinal] of changes.rows) {
            if (ordinal < 0) return
            if (kind.startsWith(presentation)) continue
            if (kind === 'checkpoint' && key === 'nextEnemyGeneration') continue
            if (kind !== 'enemyActivations' || previous.rows.has(rowKey(kind, key))) return
            const actor = index.rows.get(rowKey(kind, key))?.value
            if (
                !actor?.active ||
                actor.sourceKind !== 'runtime' ||
                actor.scopeKey !== `runtime:${source.combat?.runtimeEpoch}:world:${source.world.map_id}:${key}`
            )
                return
            if (!added++) next.combat = { ...source.combat, enemyActivations: { ...source.combat.enemyActivations } }
            next.combat.enemyActivations[key] = freeze(actor)
        }
        const generation = index.rows.get(rowKey('checkpoint', 'nextEnemyGeneration'))?.value
        if (added) {
            if (generation !== (source.combat.nextEnemyGeneration ?? 1) + added) return
            next.combat.nextEnemyGeneration = generation
        } else if (generation !== source.combat?.nextEnemyGeneration) return
        if (changes.collections.some(([name]) => name === 'home')) {
            const work = index.collections.get('home').value.head.productionWork
            if (Object.keys(work.jobs).length || work.nextAt !== null) return
            next.home = { ...source.home, productionWork: work }
        }
        return next
    }
    verifiedLogin(id, revision) {
        const index = this.#online.get(id) ?? this.#cache.get(id)
        return index?.revision === revision && index.loginVerified === true
    }
    requestRows(id, row, baseline, restoreRuntime = (state) => state, runtimeBase, nativeReads = false) {
        const previous = baseline
            ? { ...baseline, accountId: id, revision: row.revision }
            : this.#index(id, row.revision, 'identity')
        let state = runtimeBase
        const cells = new Map(),
            nativeRows = new Map()
        const base = () => {
            if (!state) {
                state = JSON.parse(row.state)
                this.restore(id, row, state, true, {
                    snapshot: previous,
                    eager: 'identity',
                    sessionRead: true,
                    local: true,
                    managedRows: true,
                })
                restoreRuntime(state)
            }
            return state
        }
        const read = (source, key) => {
            if (source !== '@state') {
                if (!nativeReads) return previous.collections.get(source)?.rows.get(key)?.value
                let rows = nativeRows.get(source)
                if (!rows) nativeRows.set(source, (rows = new Map()))
                if (!rows.has(key)) {
                    const value = requestStateRow(base(), source, key)
                    rows.set(key, Object.isFrozen(value) ? value : freeze(structuredClone(value)))
                }
                return rows.get(key)
            }
            if (!cells.has(key)) cells.set(key, freeze({ value: structuredClone(requestPath(base(), key)) }))
            return cells.get(key)
        }
        return {
            base,
            header: requestHeaderValue,
            readonlyRuntime: (state) => readonlyRequestRosters(state, freeze),
            read,
            validate: (source, key, after) => {
                if (source === '@state') {
                    requestPath({}, key)
                    if (!after || Object.keys(after).length !== 1 || !Object.hasOwn(after, 'value'))
                        throw Error('Malformed request state cell')
                } else checkCollectionUpdate(source, key, read(source, key), after)
            },
            prepare: (edits, options = {}) => {
                const stateEdits = edits.filter((edit) => edit.source === '@state'),
                    snapshot = stateEdits.length
                        ? this.packRequestPaths(id, row, previous, base(), stateEdits, options)
                        : {
                              json: null,
                              sections: {},
                              index: { ...previous },
                              changes: { core: [], position: [], rows: [], collections: [] },
                          }
                const delta = prepareCollectionUpdates(
                    snapshot.index.collections,
                    edits.filter(
                        (edit) =>
                            edit.source !== '@state' &&
                            !stateEdits.some(
                                (parent) => edit.source === parent.key || edit.source.startsWith(parent.key + '.'),
                            ),
                    ),
                    freeze,
                )
                if (delta.sizes.size) {
                    const header = JSON.parse(snapshot.json ?? row.state)
                    header.__collections = { ...header.__collections }
                    for (const [name, count] of delta.sizes) header.__collections[name] = count
                    snapshot.json = JSON.stringify(header)
                }
                return {
                    json: snapshot.json,
                    sections: {},
                    index: {
                        ...snapshot.index,
                        header: this.#online.has(id)
                            ? { state: snapshot.json ?? row.state, revision: row.revision + 1 }
                            : undefined,
                        collections: delta.groups,
                        chars: snapshot.index.chars + delta.chars,
                    },
                    changes: { ...snapshot.changes, collections: [...snapshot.changes.collections, ...delta.changes] },
                }
            },
        }
    }
    packRequestWrites(id, state, revision, writes, prefix, savedRow) {
        const row = savedRow ?? this.onlineRow(id)
        if (!row || row.revision !== revision) throw Error('Missing pending request baseline')
        const source = this.requestRows(
            id,
            { state: prefix?.index.header?.state ?? prefix?.json ?? row.state, revision },
            prefix?.index,
        )
        const roots = []
        for (const path of [...(writes.get('@state') ?? [])].sort())
            if (!roots.some((root) => path.startsWith(root + '.'))) roots.push(path)
        const edits = roots.map((key) => ({ source: '@state', key, after: { value: requestPath(state, key) } }))
        for (const [name, keys] of writes) {
            if (name === '@state' || roots.some((root) => name === root || name.startsWith(root + '.'))) continue
            for (const key of keys)
                edits.push({
                    source: name,
                    key,
                    before: source.read(name, key),
                    after: requestStateRow(state, name, key),
                })
        }
        return source.prepare(edits, { contextFields: true })
    }
    // Reuse the existing codecs on the written partitions only. This is not a
    // second save format: unmentioned rows, collections and columns are borrowed.
    packRequestPaths(id, row, previous, source, edits, { contextFields = false } = {}) {
        const before = {},
            after = {},
            paths = edits.map((edit) => edit.key)
        const sorted = paths.slice().sort()
        if (sorted.some((path, index) => index > 0 && path.startsWith(sorted[index - 1] + '.')))
            throw Error('Overlapping request state partitions')
        for (const { key, after: cell } of edits) {
            putRequestPath(before, key, requestPath(source, key))
            putRequestPath(after, key, cell.value)
        }
        if (contextFields) completeRequestContext(before, after, source, paths)
        // Currency mirrors are encoded against their canonical basic wallet.
        for (const input of [before, after])
            if (input.player?.attr_infos && !input.player.basic_info) input.player.basic_info = source.player.basic_info
        const plan = new Map(
            [...this.#layouts].filter(([name]) =>
                paths.some((path) => name === path || name.startsWith(path + '.') || path.startsWith(name + '.')),
            ),
        )
        const oldCollections = new Map(
            [...plan.keys()]
                .filter((name) => previous.collections.has(name))
                .map((name) => [name, previous.collections.get(name)]),
        )
        const kinds = new Set(),
            keys = new Set()
        const oldProjection = packCollections(before, oldCollections, freeze, (kind) => kinds.add(kind), plan)
        const oldCore = packCore(oldProjection.rest)
        const oldLocation = project(
            oldProjection.rest,
            (kind, key) => keys.add(rowKey(kind, key)),
            (kind) => kinds.add(kind),
            previous.tails,
            {},
        ).position
        const oldRows = new Map(
                [...keys].filter((key) => previous.rows.has(key)).map((key) => [key, previous.rows.get(key)]),
            ),
            oldGroups = new Map(
                [...kinds].filter((kind) => previous.groups.has(kind)).map((kind) => [kind, previous.groups.get(kind)]),
            )
        const slice = {
            accountId: id,
            revision: row.revision,
            rows: oldRows,
            groups: oldGroups,
            collections: oldCollections,
            core: oldCore,
            position: oldLocation,
            tails: previous.tails,
            partial: true,
            ordinalSource: previous.rows,
        }
        const packed = this.pack(id, after, row.revision, slice),
            next = packed.index,
            rows = new Map(previous.rows),
            groups = new Map(previous.groups),
            collections = new Map(previous.collections),
            core = previous.core.slice(),
            position = previous.position.slice(),
            header = JSON.parse(row.state),
            part = JSON.parse(packed.json)
        for (const column of ['allocators', 'world_context', 'basic_extra']) {
            const i = coreColumns.indexOf(column)
            if ((oldCore[i] !== null || next.core[i] !== null) && oldCore[i] !== previous.core[i])
                throw Error('Request must own the complete composed column: ' + column)
        }
        let chars = previous.chars
        for (const [key, value] of oldRows) {
            rows.delete(key)
            chars -= value.chars
        }
        for (const [key, value] of next.rows) {
            rows.set(key, value)
            chars += value.chars
        }
        for (const [key, value] of oldGroups) {
            groups.delete(key)
            chars -= value.chars
        }
        for (const [key, value] of next.groups) {
            groups.set(key, value)
            chars += value.chars
        }
        for (const [name, value] of oldCollections) {
            collections.delete(name)
            chars -= value.chars
        }
        for (const [name, value] of next.collections) {
            collections.set(name, value)
            chars += value.chars
        }
        const coreChanges = []
        for (let i = 0; i < core.length; i++)
            if ((oldCore[i] !== null || next.core[i] !== null) && core[i] !== next.core[i]) {
                chars +=
                    (typeof next.core[i] === 'string' ? next.core[i].length : 8) -
                    (typeof core[i] === 'string' ? core[i].length : 8)
                core[i] = next.core[i]
                coreChanges.push(i, core[i])
            }
        for (let i = 0; i < position.length; i++)
            if (oldLocation[i] !== null || next.position[i] !== null) position[i] = next.position[i]
        for (const path of paths) putRequestPath(header, path, requestPath(part, path))
        header.__collections = { ...header.__collections }
        for (const name of plan.keys()) {
            if (Object.hasOwn(part.__collections, name)) header.__collections[name] = part.__collections[name]
            else delete header.__collections[name]
        }
        header.__v5Rows = rows.size + groupSize(groups)
        return {
            json: JSON.stringify(header),
            sections: {},
            index: {
                ...previous,
                rows,
                groups,
                collections,
                core,
                position,
                chars,
                tails: { ...previous.tails, ...next.tails },
            },
            changes: { ...packed.changes, core: coreChanges },
        }
    }
    invalidate(id) {
        this.#cache.delete(id)
        if (this.#online.has(id)) this.#online.set(id, undefined)
    }
    validateLogin(id, row) {
        const state = JSON.parse(row.state)
        const index = this.restore(id, row, state, true, { eager: 'identity' })
        // Exercise the lazy decoders and reciprocal binding checks even if
        // the Login response consumes only the ID. No mutable clone escapes.
        for (const group of index.collections.values()) if (group.pending && !group.load) void group.value
        for (const group of index.groups.values())
            if (group.pending && group.count === undefined && !group.history) void group.value
        void state.player?.heros_info?.heros
        return index
    }
    isOnline(id) {
        return this.#online.has(id)
    }
    // Only the three mailbox readers consume this projection. Claims and
    // request receipts are never read here; a visibility change must rerun
    // the normal transaction on the complete state.
    mailboxSource(id, history) {
        const index = this.#online.get(id)
        const root = index?.rows.get(rowKey('ext.root', 'mailboxV1'))?.value
        const messages = index?.groups.get(mailDomain)
        if (!messages || !root?.initialized || !Array.isArray(root.history) || !object(root.views)) return
        const ledger = copyDecoded(root)
        ledger.views = index.groups.get(namespace('mailboxV1', 'views'))?.value ?? ledger.views
        if (history) {
            const group = index.groups.get(mailHistory)
            if (group) ledger.history = group.history ??= Object.freeze(Object.values(group.value))
        }
        return { mail: messages.value, mailboxV1: ledger }
    }
    cacheStats() {
        function usage(cache) {
            let accounts = 0,
                chars = 0
            for (const entry of cache.values())
                if (entry) {
                    accounts++
                    chars += entry.chars + (entry.header?.state.length ?? 0)
                }
            return { accounts, chars }
        }
        return { online: this.#online.size, active: usage(this.#online), offline: usage(this.#cache) }
    }
    historyToken(id) {
        // A frozen collection survives unrelated combat commits. Changed
        // histories acquire a new group only after the writer has committed.
        return this.#online.get(id)?.collections.get('gacha.history')
    }
    publish(id, revision, index) {
        const source = index.groups.get(mailHistory)?.source
        if (source) source.revision = revision
        if (index.remote) index.remote.revision = revision
        const live = this.#online.has(id)
        const cache = live ? this.#online : this.#cache
        if (cache.get(id) === index) return
        this.#cache.delete(id)
        if (index.chars + (index.header?.state.length ?? 0) > maxChars) {
            if (live) this.#online.set(id, undefined)
            return
        }
        if (live) {
            publishCollections(index.collections)
            for (const [kind, group] of index.groups)
                if (kind.startsWith(presentation) && !group.pending) publishRows(group.value)
            this.#online.set(id, { ...index, accountId: id, revision })
            return
        }
        // The owner may have disconnected since the worker took its snapshot.
        if (index.header) index = { ...index, header: undefined }
        let total = index.chars
        for (const value of this.#cache.values()) total += value.chars
        if (this.#cache.size >= 8 || total > maxChars) {
            // Plan admission first. If active baselines fill the budget, a
            // one-off lookup must not evict anything or exceed the bound.
            const victims = []
            for (const [key, entry] of this.#cache) {
                if (this.#pinned?.(key)) continue
                victims.push(key)
                total -= entry.chars
                if (total <= maxChars) break
            }
            if (!victims.length || total > maxChars) return
            for (const key of victims) this.#cache.delete(key)
        }
        publishCollections(index.collections)
        this.#cache.set(id, { ...index, accountId: id, revision })
    }
    clear() {
        this.#cache.clear()
        this.#online.clear()
    }
    #index(id, revision, eager = false) {
        const cached = this.#online.get(id) ?? this.#cache.get(id)
        if (cached?.revision === revision) {
            // Complete the group before any business view or writable baseline
            // escapes. A stale read must not substitute another revision's rows.
            if (eager !== 'identity') cached.collections.get('gacha.history')?.load?.(revision)
            if (this.#cache.size > 1 && !this.#online.has(id)) {
                this.#cache.delete(id)
                this.#cache.set(id, cached)
            }
            return cached
        }
        if (this.db.inTransaction) return this.#loadIndex(id, revision, eager)
        const index = this.#readIndex(id, revision, eager)
        this.publish(id, revision, index)
        return index
    }
    #loadIndex(id, revision, eager) {
        const player = this.select.get(id)
        const index = {
            tails: {},
            accountId: id,
            revision,
            rows: new Map(),
            groups: new Map(),
            collections: new Map(),
            core: coreColumns.map((k) => player?.[k] ?? null),
            chars: 0,
            position: coords.map((k) => player?.[k] ?? null),
        }
        if (!player) {
            if (revision !== 0) throw Error('Missing player at revision ' + revision)
            return index
        }
        if (player.revision !== revision) throw Error('Player revision mismatch: ' + id)
        this.#collections ??= collectionReaders(this.db)
        readCollections(this.#collections, id, index, freeze, eager)
        index.chars += coreSize(index.core)
        const summary = eager === 'identity' && this.mailHeads?.get(id)
        if (summary) {
            const group = readGroup(mailHistory)
            for (let i = 0; i < summary.n; i++) group.rows.set(String(i), { ordinal: i, version: String(i + 1) })
            group.chars = summary.chars
            group.source = this.mailBodies(id, revision, group.rows)
            index.groups.set(mailHistory, group)
            index.chars += summary.chars
        }
        for (const reader of this.readers) {
            const { i, stmt, positions } = summary && reader.i === 2 ? this.withoutHistory : reader
            let raw
            if (reader === this.allDisplays && eager === 'identity' && this.displayHeads) {
                const local = presentation + player.current_map_id
                const heads = this.displayHeads.all(id, local)
                for (const h of heads)
                    if (h.located !== h.n || h.lo !== h.hi || h.lo !== Number(h.kind.slice(presentation.length)))
                        throw Error('Presentation map mismatch')
                if (heads.every((h) => h.typed)) {
                    if (heads.length) remoteDisplays(index, heads, this.remoteDisplays, positions)
                    raw = this.localDisplays.all(id, local)
                }
            }
            raw ??= stmt.all(id)
            const domain = positions[columns[i][0]]
            for (let start = 0; start < raw.length;) {
                const kind = raw[start][domain]
                if (tableFor(kind) !== i) throw Error('Invalid player domain ' + kind)
                let end = start + 1
                while (end < raw.length && raw[end][domain] === kind) end++
                const items = raw.slice(start, end)
                start = end
                const map = kind.startsWith(presentation) ? Number(kind.slice(presentation.length)) : null
                if (map !== null) {
                    const display = typedDisplay(kind, map, items, positions)
                    if (display) {
                        index.groups.set(kind, display)
                        index.chars += display.chars
                        continue
                    }
                }
                const group = groupedDomain(kind) ? readGroup(kind) : null
                if (group) index.groups.set(kind, group)
                const sharedFields = group && fields(kind)
                const owner = group && i === 2 ? extensionOwner(kind) : null
                const hero = kind.startsWith(cooldown) ? kind.slice(cooldown.length) : null
                for (const row of inOrder(items, positions.ordinal)) {
                    const key = row[positions[columns[i][1]]]
                    const r = { ordinal: row[positions.ordinal], payload: row[positions.payload] }
                    const projected = group ? sharedFields : fields(kind, key)
                    if (projected)
                        for (const field in projected) {
                            const col = projected[field]
                            r[col] = row[positions[col]]
                        }
                    if (
                        i === 2 &&
                        row[positions.owner] != null &&
                        row[positions.owner] !== (owner ?? extensionOwner(kind, key))
                    )
                        throw Error('Invalid extension owner ' + kind)
                    if (Buffer.isBuffer(r.payload))
                        r.payload = inflateSync(r.payload, { maxOutputLength: 512 * 1024 }).toString('utf8')
                    const chars = r.payload.length + key.length + 128 + (i === 1 ? receiptChars(r) : 0)
                    if (group) {
                        if (hero !== null && hero !== row[positions.hero_guid]) throw Error('Cooldown owner mismatch')
                        if (map !== null && row[positions.map_id] !== map) throw Error('Presentation map mismatch')
                        if (kind === mailHistory) r.version = row[positions.mail_version]
                        r.chars = chars
                        group.rows.set(key, r)
                        group.chars += chars
                        index.chars += chars
                        continue
                    }
                    const v = actorFields.has(kind)
                        ? actorRow(
                              kind,
                              key,
                              columnLists.get(kind).map((name) => r[name] ?? null),
                          )
                        : encodedKinds.has(kind)
                          ? encodedRow(kind, key, r.ordinal, r.payload)
                          : entry(kind, key, assemble(kind, key, r), r.ordinal, chars)
                    index.rows.set(rowKey(kind, key), v)
                    if (kind === 'breakBlock' || kind === 'recentBlock') index.tails[kind] = v
                    index.chars += v.chars
                }
            }
        }
        return index
    }
    restore(
        id,
        row,
        state,
        borrow,
        { eager = !borrow, managedRows = false, sessionRead = false, local = false, snapshot } = {},
    ) {
        const index = snapshot ?? this.#index(id, row.revision, eager)
        if (borrow && !sessionRead && eager !== 'identity') index.remote?.open?.()
        if (state.__v5Rows !== index.rows.size + groupSize(index.groups))
            throw Error('Incomplete v5 player rows for ' + id)
        delete state.__v5Rows
        for (const [i, key] of Object.keys(location).entries()) {
            const v = index.position[i]
            if (v !== null) assign(['x', 'y', 'z'].includes(key) ? state.world.pos : state.world, key, v)
        }
        const starts = index.tails.effectBlock ? null : []
        for (const r of index.rows.values()) {
            const value = restoredValue(r, borrow, local)
            restoreRow(state, r.kind, r.key, value)
            if (starts && r.kind === 'effectBlock') starts.push(value[0]?.[0])
        }
        if (starts?.length) index.tails.effectBlock = starts
        restoreCollections(state, index, borrow, managedRows, freeze, local)
        for (const [kind, g] of index.groups) {
            let pair = nestedDomain.get(kind)
            if (kind.startsWith(trackingDeaths)) pair = ['petTrackingDeaths', kind.slice(trackingDeaths.length)]
            else if (kind.startsWith(presentation)) pair = ['combatEnemyPresentations', kind.slice(presentation.length)]
            const skill = kind.startsWith(cooldown)
            const parent = skill ? state.combat?.heroCooldowns?.actors : pair ? state[pair[0]] : state
            const name = skill ? kind.slice(cooldown.length) : (pair?.[1] ?? byDomain.get(kind) ?? kind)
            const target = parent?.[name]
            if (!target || !Object.hasOwn(parent, name) || Object.keys(target).length)
                throw Error('Invalid stored collection ' + name)
            if (kind === mailDomain && !Array.isArray(target)) throw Error('Invalid stored mail list')
            if (kind === mailHistory && Array.isArray(target) && g.pending && (borrow || managedRows)) {
                // Session reads (including timers) may keep the SQL window.
                // A deferred writer needs a complete snapshot before G1 can
                // advance the durable revision beneath its second draft.
                if (borrow && !sessionRead && eager !== 'identity') g.source?.open?.()
                g.history ??= lazyMailHistory(g.rows, freeze, g.source)
                if (g.history) {
                    parent[name] = g.history
                    continue
                }
            }
            if (Array.isArray(target) && kind !== mailDomain) {
                const items = g.value
                for (const key of Object.keys(items)) assign(target, key, copyDecoded(items[key]))
            } else if ((borrow || managedRows) && kind.startsWith(presentation)) {
                deferDisplay(parent, name, g, borrow)
            } else if (borrow && g.pending && pair?.[0] !== 'mailboxV1') {
                Object.defineProperty(parent, name, {
                    enumerable: true,
                    configurable: true,
                    get: () => g.value,
                    set(value) {
                        Object.defineProperty(this, name, {
                            value,
                            writable: true,
                            enumerable: true,
                            configurable: true,
                        })
                    },
                })
            } else
                parent[name] =
                    borrow && pair?.[0] !== 'mailboxV1'
                        ? g.value
                        : kind === 'energySpec'
                          ? structuredClone(g.value)
                          : copyDecoded(g.value)
        }
        restoreCore(state, index.core)
        if (borrow && !index.groups.has('ext.preview') && state.petCatchPreviews) Object.freeze(state.petCatchPreviews)
        if (borrow && state.combatEnemyPresentations) Object.freeze(state.combatEnemyPresentations)
        return index
    }
    // The caller has proved all other branches unchanged. Reuse the committed
    // index and codecs; only the declared lease/calendar partitions and display
    // rows can differ. Unsupported structures retain the complete save path.
    packPresence(id, revision, state, old, staged, idleClock, calendar = false) {
        if (
            !old ||
            this.#online.get(id) !== old ||
            old.header?.revision !== revision ||
            this.#presenceLayouts.size !== 2 ||
            !object(state.worldObjectAoi?.agents)
        )
            return
        // Patch the latest private index, but always calculate SQL changes
        // against the durable revision. Never link one staged index to another.
        const current = staged?.index ?? old
        const header = JSON.parse(current.header.state)
        const maps = state.combatEnemyPresentations
        if (maps !== undefined && !object(maps)) return
        if (!same(Object.keys(maps ?? {}), Object.keys(header.combatEnemyPresentations ?? {}))) return
        let plan = calendar ? this.#calendarLayouts : this.#presenceLayouts
        if (idleClock) plan = calendar ? new Map([...plan, ['home', this.#layouts.get('home')]]) : this.#idleLayouts
        const input = { worldObjectAoi: state.worldObjectAoi }
        if (calendar) {
            for (const name of ['worldObjects', 'worldDailyCollectionClock', 'battlePass']) {
                if (state[name] !== undefined && !plan.has(name)) return
                input[name] = state[name]
            }
            if (input.battlePass?.seasons !== undefined && !plan.has('battlePass.seasons')) return
        }
        if (idleClock) {
            const head = current.collections.get('home')?.value.head
            if (!plan.get('home') || !head?.productionWork) return
            input.home = { ...head, productionWork: { ...head.productionWork, settledAt: idleClock } }
        }
        const delta = packCollections(input, old.collections, freeze, null, plan)
        // A disappearing namespace needs the complete structural validator.
        // A newly prepared calendar namespace can be added without opening combat.
        for (const name of plan.keys()) if (current.collections.has(name) && !delta.groups.has(name)) return
        const collections = new Map(current.collections)
        let chars = current.chars
        let added = false
        for (const [name, g] of delta.groups) {
            const prior = current.collections.get(name)
            if (!prior && !calendar) return
            added ||= !prior
            collections.set(name, g)
            chars += g.chars - (prior?.chars ?? 0)
            header.__collections[name] = delta.sizes[name]
        }
        if (added) {
            const sizes = {}
            for (const name of this.#layouts.keys())
                if (Object.hasOwn(header.__collections, name)) sizes[name] = header.__collections[name]
            if (Object.keys(sizes).length !== Object.keys(header.__collections).length) return
            header.__collections = sizes
        }
        if (staged) for (const row of staged.changes.collections) if (!plan.has(row[0])) delta.changes.push(row)
        const rows = [],
            groups = new Map(current.groups),
            replaced = new Set()
        let flatRows = current.rows
        if (state.combat) {
            if (staged) return
            const counterKey = rowKey('checkpoint', 'nextEnemyGeneration'),
                counter = current.rows.get(counterKey),
                values = state.combat.enemyActivations
            if (!counter || !object(values)) return
            const before = [...current.rows.values()]
                    .filter((row) => row.kind === 'enemyActivations')
                    .sort((a, b) => a.ordinal - b.ordinal),
                keys = Object.keys(values)
            if (
                keys.length <= before.length ||
                before.some((row, i) => keys[i] !== row.key || !same(row.value, values[row.key]))
            )
                return
            if (state.combat.nextEnemyGeneration !== counter.value + keys.length - before.length) return
            flatRows = new Map(current.rows)
            let ordinal = before.length ? before.at(-1).ordinal + 1 : 0
            for (const key of keys.slice(before.length)) {
                const row = presenceRow('enemyActivations', key, values[key], ordinal++, rows)
                if (!row) return
                flatRows.set(rowKey('enemyActivations', key), row)
                chars += row.chars
                header.__v5Rows++
            }
            const next = presenceRow(
                'checkpoint',
                'nextEnemyGeneration',
                state.combat.nextEnemyGeneration,
                counter.ordinal,
                rows,
            )
            if (!next) return
            flatRows.set(counterKey, next)
            chars += next.chars - counter.chars
        }
        for (const map of Object.keys(maps ?? {})) {
            const kind = presentation + map,
                prior = groups.get(kind)
            if (!prior) return
            if (unopenedMaps.get(Object.getOwnPropertyDescriptor(maps, map)?.get) === prior) continue
            if (!object(maps[map])) return
            const g = packGroup(kind, maps[map], old.groups.get(kind), rows)
            replaced.add(kind)
            groups.set(kind, g)
            chars += g.chars - prior.chars
            header.__v5Rows += g.rows.size - prior.rows.size
        }
        if (staged) for (const row of staged.changes.rows) if (!replaced.has(row[0])) rows.push(row)
        const json = JSON.stringify(header)
        return {
            json: json === old.header.state ? null : json,
            sections: {},
            index: {
                ...current,
                rows: flatRows,
                collections,
                groups,
                chars,
                header: { state: json, revision: revision + 1 },
            },
            changes: {
                rows,
                collections: delta.changes,
                core: staged?.changes.core ?? [],
                position: staged?.changes.position ?? [],
            },
        }
    }
    packMovement(id, revision, world, scene) {
        const old = this.#online.get(id)
        if (
            old?.revision !== revision ||
            old.header?.revision !== revision ||
            old.rows.has(rowKey('ext.world', 'angle')) ||
            old.rows.has(rowKey('ext.world', 'area_id'))
        )
            return
        const base = scene?.index ?? old,
            position = old.position.slice()
        for (const name of ['x', 'y', 'z', 'angle', 'area_id']) {
            const value = name === 'angle' || name === 'area_id' ? world[name] : world.pos[name]
            if (!Number.isSafeInteger(value) && value !== undefined) return
            position[coords.indexOf(location[name])] = value ?? null
        }
        const core = movementCore(old.core, world)
        const chars = base.chars + (core === base.core ? 0 : coreSize(core) - coreSize(base.core))
        return {
            json: scene?.json ?? null,
            sections: {},
            index: { ...base, header: { state: base.header.state, revision: revision + 1 }, core, position, chars },
            changes: {
                rows: scene?.changes.rows ?? [],
                collections: scene?.changes.collections ?? [],
                core: core === old.core ? [] : coreDelta(old.core, core),
                position: coreDelta(old.position, position),
            },
        }
    }
    // Tests and replays compare every save that reuses rows with a full one.
    static verifyCarried = false
    pack(id, state, revision, baseline, lent) {
        const packed = this.#pack(id, state, revision, baseline, lent)
        if (CombatLayout.verifyCarried && lent) {
            const plain = (x) => [
                x.json,
                x.changes,
                [...x.index.rows].map(([k, row]) => [k, row.ordinal, row.chars]),
                [...x.index.groups].map(([k, g]) => [k, [...g.rows.keys()], g.chars]),
                [...x.index.collections].map(([k, g]) => [k, g.count ?? g.rows.size, g.chars]),
                [x.index.chars, x.index.tails, x.index.core, x.index.position],
            ]
            if (!isDeepStrictEqual(plain(packed), plain(this.#pack(id, state, revision, baseline))))
                throw Error('Reused rows differ from a full save')
        }
        return packed
    }
    // Whether packFields() can save a change of this field by itself. Every
    // other one takes the full path.
    storedAlone(name, branch) {
        if (branch === 'combat') return !wholeCombat.has(name)
        if (branch === 'world')
            return (
                isContextField(name) ||
                positionFields.has(name) ||
                !(isLocated(name) || this.#layouts.has('world.' + name))
            )
        if (branch === 'player') return name === 'heros_info' || walletFields.has(name)
        if (branch) return this.#collectionRoot(branch)
        if (!this.#splitRoots) {
            this.#splitRoots = new Set([
                ...['player', 'world', 'combat', 'mail', 'chatWorldRoom', 'cultRankProgress', 'schema'],
                ...['starterProfile', 'bossBattleTrace', 'combatEnemyPresentations', 'petTrackingDeaths'],
                ...nested.keys(),
                ...linkedRoots,
            ])
        }
        return isAllocator(name) || (!this.#splitRoots.has(name) && !isCoreField(name, 'root'))
    }
    #splitRoots
    // The collections below one root, for roots that hold no equipment links.
    #collectionRoot(root) {
        if (!this.#rootPlans) {
            this.#rootPlans = new Map()
            for (const [name, spec] of this.#layouts) {
                const [root] = spec.path
                if (linkedRoots.has(root) || nested.has(root) || name === 'gacha.history') continue
                if (!this.#rootPlans.has(root)) this.#rootPlans.set(root, new Map())
                this.#rootPlans.get(root).set(name, spec)
            }
        }
        return this.#rootPlans.has(root)
    }
    #rootPlans
    // The header lists the size of every collection, in layout order.
    #resized(json, counts) {
        const mark = ',"__collections":',
            at = json.lastIndexOf(mark),
            end = json.lastIndexOf(',"__v5Rows":')
        if (at < 0 || end < at) return
        const old = JSON.parse(json.slice(at + mark.length, end)),
            sizes = {}
        for (const name of this.#layouts.keys()) {
            const n = counts.has(name) ? counts.get(name) : old[name]
            if (n !== undefined) sizes[name] = n
        }
        return json.slice(0, at + mark.length) + JSON.stringify(sizes) + json.slice(end)
    }
    // Save a few fields on top of the rows of the previous revision. The result
    // equals a full save of `state`, which differs from `base`, the state those
    // rows describe, only in `paths`. Undefined when it cannot be done this way.
    packFields(id, state, base, revision, paths) {
        const previous = this.#online.get(id)
        if (previous?.revision !== revision || previous.header?.revision !== revision || previous.partial) return
        const changes = [],
            rows = new Map(previous.rows),
            next = new Map()
        let { chars, core, groups, position, tails, collections } = previous,
            world = false,
            moved = false,
            allocated = false
        const set = (k, row, old) => {
            // A row that moved to the end of its kind is also listed there.
            if (old && old.ordinal !== row.ordinal) rows.delete(k)
            rows.set(k, row)
            chars += row.chars - (old?.chars ?? 0)
        }
        const remove = (k, kind, key) => {
            const old = previous.rows.get(k)
            if (!old) return
            changes.push([kind, key, -1])
            rows.delete(k)
            chars -= old.chars
        }
        // One field of a kind that also holds others.
        const put = (kind, key, holder) => {
            const k = rowKey(kind, key),
                old = previous.rows.get(k)
            if (!Object.hasOwn(holder, key)) return remove(k, kind, key)
            if (old?.value !== undefined && same(old.value, holder[key])) return
            let ordinal = old?.ordinal
            if (ordinal === undefined) {
                ordinal = next.get(kind)
                if (ordinal === undefined) {
                    ordinal = 0
                    for (const row of rows.values()) if (row.kind === kind) ordinal = Math.max(ordinal, row.ordinal + 1)
                }
                next.set(kind, ordinal + 1)
            }
            const row = encodeRow(previous, changes, next, k, kind, key, holder[key], ordinal)
            if (!row) return false
            set(k, row, old)
            // As adopt() does after a full save.
            if (kind === 'ext.root' && object(row.value)) holder[key] = freeze(row.value)
        }
        // Every row of a kind, in the order of its dictionary.
        const order = new Map()
        const emit = (kind, key, value, ordinal, held) => {
            const k = rowKey(kind, key),
                row = encodeRow(previous, changes, order, k, kind, key, value, ordinal, held)
            if (!row) return
            seen.add(k)
            if (row !== previous.rows.get(k)) set(k, row, previous.rows.get(k))
        }
        const seen = new Set()
        const drop = (kind, keys) => {
            for (const key of keys) {
                const k = rowKey(kind, key)
                if (!seen.has(k)) remove(k, kind, key)
            }
        }
        const history = (kind, values) => {
            const old = []
            for (const row of previous.rows.values()) if (row.kind === kind) old.push(row.key)
            tails = { ...tails }
            delete tails[kind]
            receiptBlocks(emit, kind, values, previous.tails, tails)
            drop(kind, old)
        }
        const group = (kind, value) => {
            const old = previous.groups.get(kind)
            if (!old) return false
            const now = packGroup(kind, value, old, changes)
            if (now === old) return old
            if (groups === previous.groups) groups = new Map(groups)
            groups.set(kind, now)
            chars += now.chars - old.chars
            return now
        }
        const packed = [],
            counts = new Map()
        // One root with everything stored below it.
        const collected = (root) => {
            const plan = this.#rootPlans.get(root)
            if (root === 'pets') {
                // Heroes are stored relative to the pets they carry.
                const old = previous.collections.get('pets')?.value,
                    pets = state.pets,
                    dirty = old && pets && (petDelta(old, pets) ?? pets.keys())
                if (!dirty || old.length !== pets.length) return false
                for (const i of dirty)
                    if (old[i]?.guid !== pets[i]?.guid || old[i].hero_id !== pets[i].hero_id) return false
            }
            const part = Object.hasOwn(state, root) ? { [root]: state[root] } : {},
                found = packCollections(part, previous.collections, freeze, undefined, plan)
            packed.push(...found.changes)
            for (const name of plan.keys()) {
                const old = previous.collections.get(name),
                    now = found.groups.get(name)
                counts.set(name, found.sizes[name])
                if (now === old) continue
                if (collections === previous.collections) collections = new Map(collections)
                if (now) collections.set(name, now)
                else collections.delete(name)
                chars += (now?.chars ?? 0) - (old?.chars ?? 0)
            }
            if (put('ext.root', root, found.rest) === false) return false
            // Unchanged collections are shared again too, not kept as copies.
            if (found.groups.size) {
                const draft = new SharedDraft(part)
                adoptCollections(draft, { collections: found.groups }, freeze)
                state[root] = draft.state[root]
            }
            return true
        }
        // Balances are stored once for basic_info and its mirror in attr_infos.
        const wallet = () => {
            const { basic_info, attr_infos, sbag_infos } = state.player,
                old = base.player
            if (![basic_info, attr_infos, sbag_infos, old.basic_info, old.attr_infos, old.sbag_infos].every(object))
                return false
            const part = { player: { basic_info, attr_infos, sbag_infos } },
                plan = new Map([[bagItems, this.#layouts.get(bagItems)]]),
                found = packCollections(part, previous.collections, freeze, undefined, plan),
                items = found.groups.get(bagItems),
                columns = packCore(found.rest)
            if (!items || !previous.collections.has(bagItems)) return false
            packed.push(...found.changes)
            counts.set(bagItems, found.sizes[bagItems])
            if (items !== previous.collections.get(bagItems)) {
                if (collections === previous.collections) collections = new Map(collections)
                collections.set(bagItems, items)
                chars += items.chars - previous.collections.get(bagItems).chars
            }
            const draft = new SharedDraft(part)
            adoptCollections(draft, { collections: found.groups }, freeze)
            state.player.sbag_infos = draft.state.player.sbag_infos
            core = core.slice()
            for (const i of walletColumns) core[i] = columns[i]
            if (Object.keys(found.rest.player.basic_info).length) return false
            for (const name of ['attr_infos', 'sbag_infos'])
                if (put('ext.player', name, found.rest.player) === false) return false
            return true
        }
        const done = new Set()
        for (const [branch, name] of paths) {
            if (this.#collectionRoot(branch)) {
                if (!done.has(branch) && !collected(branch)) return
                done.add(branch)
            } else if (name === undefined && isAllocator(branch)) allocated = true
            else if (name === undefined) {
                const kind = byRoot.get(branch) ?? (businessReceipts.has(branch) ? branch : undefined)
                if (kind) {
                    const a = base[branch],
                        b = state[branch]
                    if (!a || !b || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return
                    const now = group(kind, b)
                    if (!now) return
                    if (object(b) && object(now.value)) state[branch] = now.value
                } else if (put(actorRoots.has(branch) ? 'actorRoot' : 'ext.root', branch, state) === false) return
            } else if (branch === 'world') {
                if (isContextField(name)) world = true
                else if (positionFields.has(name)) moved = true
                else if (put('ext.world', name, state.world) === false) return
            } else if (branch === 'player' && walletFields.has(name)) {
                if (!done.has('wallet') && !wallet()) return
                done.add('wallet')
            } else if (branch === 'player') {
                const a = base.player.heros_info,
                    b = state.player.heros_info
                if (!object(a) || !object(b) || Object.keys(a).join() !== Object.keys(b).join()) return
                if (Object.keys(a).some((key) => key !== 'battle_infos' && !same(a[key], b[key]))) return
                if (!Array.isArray(a.battle_infos) || !Array.isArray(b.battle_infos)) return
                const ids = b.battle_infos.map((actor) => String(actor.hero_id))
                if (new Set(ids).size !== ids.length || !ids.every((key) => /^\d+$/.test(key))) return
                for (const [i, key] of ids.entries()) emit('vital', key, b.battle_infos[i], i)
                drop(
                    'vital',
                    a.battle_infos.map((actor) => String(actor.hero_id)),
                )
            } else if (name === 'heroCooldowns') {
                const a = base.combat.heroCooldowns,
                    b = state.combat.heroCooldowns
                if (!object(a) || !object(b) || !object(a.actors) || !object(b.actors)) return
                if (!sameOrder(a, b)) return
                let kept = b
                if (same(a.actors, b.actors)) kept = state.combat.heroCooldowns = { ...b, actors: a.actors }
                else {
                    const guids = Object.keys(b.actors)
                    if (guids.length !== Object.keys(a.actors).length || !sameOrder(a.actors, b.actors)) return
                    for (const guid of guids)
                        if (!object(b.actors[guid]) || !group(cooldown + guid, b.actors[guid])) return
                }
                for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
                    if (key !== 'actors' && put(name, key, kept) === false) return
            } else if (name === 'elements') {
                if (!heldMap(base.combat, name) || !heldMap(state.combat, name)) return
                history('effectBlock', savedEffects(state.combat))
            } else if (name === 'serverBreakHurtReceipts') {
                if (!heldMap(base.combat, name) || !heldMap(state.combat, name)) return
                history('breakBlock', BreakReceiptSnapshot.from(state.combat))
            } else if (dictionaries.has(name) && !connectionOnly.has(name)) {
                const a = base.combat[name],
                    b = state.combat[name]
                if (!object(a) || !object(b)) return
                for (const key of Object.keys(b)) {
                    const k = rowKey(name, key),
                        old = b[key] === a[key] && previous.rows.get(k)
                    // The very same record in the same place keeps its row.
                    if (old && old.ordinal >= (order.get(name) ?? 0)) {
                        order.set(name, old.ordinal + 1)
                        seen.add(k)
                    } else emit(name, key, b[key])
                }
                drop(name, Object.keys(a))
            } else if (!connectionOnly.has(name) && put('checkpoint', name, state.combat) === false) return
        }
        if (world) core = movementCore(core, state.world)
        if (allocated) core = allocatorCore(core, state)
        if (moved) {
            // Only plain coordinates of the shape already stored; see packMovement().
            const { pos } = state.world,
                old = base.world.pos
            const numbers = ['angle', 'area_id', 'point_id']
            if (!object(pos) || !object(old) || Object.keys(pos).join() !== Object.keys(old).join()) return
            if (numbers.some((key) => previous.rows.has(rowKey('ext.world', key)))) return
            position = position.slice()
            for (const key of Object.keys(pos)) {
                if (!['x', 'y', 'z'].includes(key)) {
                    if (!same(pos[key], old[key])) return
                } else if (Number.isSafeInteger(pos[key]) && Number.isSafeInteger(old[key]))
                    position[coords.indexOf(location[key])] = pos[key]
                else return
            }
            for (const key of numbers) {
                const value = state.world[key]
                if (!Number.isSafeInteger(value) && value !== undefined) return
                position[coords.indexOf(location[key])] = value ?? null
            }
        }
        chars += core === previous.core ? 0 : coreSize(core) - coreSize(previous.core)
        let json = previous.header.state
        if (counts.size && !(json = this.#resized(json, counts))) return
        const before = previous.rows.size + groupSize(previous.groups),
            size = rows.size + groupSize(groups)
        if (size !== before) {
            const end = `"__v5Rows":${before}}`
            if (!json.endsWith(end)) return
            json = json.slice(0, -end.length) + `"__v5Rows":${size}}`
        }
        return {
            json: json === previous.header.state ? null : json,
            sections: {},
            index: {
                tails,
                header: { state: json, revision: revision + 1 },
                remote: previous.remote?.open ? previous.remote : undefined,
                rows,
                groups,
                core,
                collections,
                chars,
                position,
            },
            changes: {
                rows: changes,
                core: coreDelta(previous.core, core),
                collections: packed,
                position: coreDelta(previous.position, position),
            },
        }
    }
    // Compare such a save with a full one of the same state. Only the order of
    // rows within a kind has a meaning.
    checkFields(id, state, revision, snap) {
        const sorted = (list) => list.map((x) => JSON.stringify(x)).sort()
        const plain = (x) => [
            x.json,
            sorted(x.changes.rows),
            x.changes.core,
            sorted(x.changes.collections),
            x.changes.position,
            sorted([...x.index.rows].map(([k, row]) => [k, row.ordinal, row.chars, row.value])),
            sorted([...x.index.groups].map(([k, g]) => [k, [...g.rows.keys()], g.chars])),
            sorted([...x.index.collections].map(([k, g]) => [k, g.count ?? g.rows.size, g.chars])),
            [x.index.chars, x.index.core, x.index.position],
        ]
        if (!isDeepStrictEqual(plain(snap), plain(this.#pack(id, state, revision))))
            throw Error('Reused rows differ from a full save')
    }
    // What a lent value was stored as: its rows, groups and header remainder.
    // Recorded once the value is lent, when no writer can hold it any more.
    #carried = new WeakMap()
    #storedAs = new WeakMap()
    #rootNames
    #carry(state, previous, rows, groups, tails, order, lent) {
        const kept = new Map()
        if (!lent || previous.partial || !previous.rows.size) return
        const known = this.#carried,
            storedAs = this.#storedAs
        if (!this.#rootNames) {
            this.#rootNames = new Map()
            for (const [name, { path }] of this.#layouts) {
                if (!this.#rootNames.has(path[0])) this.#rootNames.set(path[0], [])
                this.#rootNames.get(path[0]).push(name)
            }
        }
        const names = this.#rootNames
        let trace,
            packed,
            chars = 0
        function find(scope, name, value) {
            const found = known.get(value)
            if (found?.scope !== scope || found.name !== name) return
            for (let i = 0; i < found.rows.length; i += 2)
                if (previous.rows.get(found.rows[i]) !== found.rows[i + 1]) return
            for (const [kind, group] of found.groups) if (previous.groups.get(kind) !== group) return
            for (const [kind, tail] of found.tails) if (previous.tails?.[kind] !== tail) return
            if (found.collections)
                for (const [kind, group] of found.collections) if (previous.collections.get(kind) !== group) return
            return found
        }
        function apply(found, target) {
            // A row keeps its position only while no earlier row of its kind moved past it.
            const next = new Map()
            for (let i = 1; i < found.rows.length; i += 2) {
                const { kind, ordinal } = found.rows[i]
                if (receiptKinds.has(kind)) continue
                if (ordinal < (next.get(kind) ?? order.get(kind) ?? 0)) return false
                next.set(kind, ordinal + 1)
            }
            for (const [kind, ordinal] of next) order.set(kind, ordinal)
            for (let i = 0; i < found.rows.length; i += 2) rows.set(found.rows[i], found.rows[i + 1])
            for (const [kind, group] of found.groups) groups.set(kind, group)
            for (const [kind, tail] of found.tails) tails[kind] = tail
            if (found.head !== undefined) target[found.name] = found.head
            chars += found.chars
            return true
        }
        function untouched(path) {
            let at = state
            for (let i = 0; i < path.length; i++) {
                if ((i ? lentFields(at) : lent.roots)?.has(path[i])) return true
                at = at?.[path[i]]
                if (at === null || typeof at !== 'object') return false
            }
            return false
        }
        // The request replaced the enclosing record and kept this part of it.
        const inherited = (scope, value) =>
            scope === 'vital' ? untouched(['player', 'heros_info', 'battle_infos']) : value === lent.cooldowns
        const start = (scope, name, value, shell) => {
            trace = { scope, name, value, shell, rows: [], groups: [], tails: [], chars: 0 }
        }
        for (const name of lent.roots) {
            const value = state[name]
            if (value === null || typeof value !== 'object' || linkedRoots.has(name)) continue
            const found = find('', name, value)
            if (found) kept.set(name, found)
        }
        return {
            kept,
            // Rows shared with other callers are only collected while tracing.
            row(key, row) {
                if (trace) {
                    trace.rows.push(key, row)
                    trace.chars += row.chars
                }
            },
            group(kind, group) {
                if (trace) {
                    trace.groups.push([kind, group])
                    trace.chars += group.chars
                }
            },
            collections(result) {
                packed = result
                // Stored entirely as collections: nothing is left to project.
                for (const name of lent.roots) {
                    const value = state[name]
                    if (Object.hasOwn(result.rest, name) || value === null || typeof value !== 'object') continue
                    if (kept.has(name) || linkedRoots.has(name)) continue
                    start('', name, value)
                    this.done('', {})
                }
            },
            root(name, head) {
                const found = kept.get(name)
                if (found && apply(found, head)) return true
                const value = state[name]
                if (value !== null && typeof value === 'object' && lent.roots.has(name) && !linkedRoots.has(name))
                    start('', name, value, packed.rest[name])
                return false
            },
            field(scope, name, value, target) {
                if (trace || value === null || typeof value !== 'object') return false
                if (scope === 'combat' ? !lent.fields?.has(name) : !inherited(scope, value)) return false
                const found = find(scope, name, value)
                if (found && apply(found, target)) return true
                start(scope, name, value)
                return false
            },
            lent: untouched,
            storedAs: (value) => storedAs.get(value),
            stored: (value, group) => {
                if (value !== null && typeof value === 'object') storedAs.set(value, group)
            },
            done(scope, target) {
                if (trace?.scope !== scope) return
                const { value, ...found } = trace
                trace = undefined
                for (const kind of receiptKinds)
                    if (tails[kind] && found.rows.some((row, i) => i % 2 && row.kind === kind))
                        found.tails.push([kind, tails[kind]])
                found.head = target[found.name]
                if (found.scope === '')
                    found.collections = new Map(
                        (names.get(found.name) ?? [])
                            .filter((name) => packed.groups.has(name))
                            .map((name) => [name, packed.groups.get(name)]),
                    )
                known.set(value, found)
            },
            chars: () => chars,
        }
    }
    #pack(id, state, revision, baseline, lent) {
        if (baseline && (baseline.accountId !== id || baseline.revision !== revision))
            throw Error('Mismatched player baseline')
        const previous = baseline ?? this.#index(id, revision)
        const rows = new Map(),
            changes = [],
            order = new Map()
        let chars = 0
        function emit(kind, key, value, ordinal, held) {
            const k = rowKey(kind, key),
                row = encodeRow(previous, changes, order, k, kind, key, value, ordinal, held)
            if (!row) return
            rows.set(k, row)
            chars += row.chars
            carry?.row(k, row)
        }
        const groups = new Map(),
            tails = {}
        const carry = this.#carry(state, previous, rows, groups, tails, order, lent)
        function collect(kind, input, unopened = false) {
            const old = previous.groups.get(kind)
            const g = unopened && input === old ? old : packGroup(kind, unopened ? input.value : input, old, changes)
            groups.set(kind, g)
            chars += g.chars
            carry?.group(kind, g)
        }
        const collections = packCollections(state, previous.collections, freeze, collect, this.#layouts, carry)
        carry?.collections(collections)
        const core = packCore(collections.rest)
        function keep(kind, input) {
            // A new account's seed still belongs to its caller.
            if (!replacedOnly.has(kind) || previous.partial || !previous.rows.size) return false
            const known = storedRows.get(input)
            if (known) {
                let i = 0
                while (i < known.length && previous.rows.get(known[i]) === known[i + 1]) i += 2
                if (i === known.length) {
                    for (i = 0; i < known.length; i += 2) {
                        rows.set(known[i], known[i + 1])
                        chars += known[i + 1].chars
                        carry?.row(known[i], known[i + 1])
                    }
                    return true
                }
            }
            const stored = [],
                keys = Object.keys(input)
            for (const key of keys) {
                emit(kind, key, input[key])
                const k = rowKey(kind, key),
                    row = rows.get(k)
                if (row) stored.push(k, row)
            }
            if (stored.length === keys.length * 2) storedRows.set(freeze(input), stored)
            return true
        }
        const { head, position } = project(collections.rest, emit, collect, previous.tails, tails, keep, carry)
        for (const [kind, g] of previous.groups)
            if (!groups.has(kind)) {
                g.source?.open?.()
                for (const key of g.rows.keys()) changes.push([kind, key, -1])
            }
        const json = JSON.stringify({
            ...head,
            __collections: collections.sizes,
            __v5Rows: rows.size + groupSize(groups),
        })
        for (const [k, r] of previous.rows) if (!rows.has(k)) changes.push([r.kind, r.key, -1])
        const header = this.#online.has(id) ? { state: json, revision: revision + 1 } : undefined
        return {
            // Null omits a write only when the exact committed revision owns
            // the same bytes. Keep the complete header in the private index.
            json: header && previous.header?.revision === revision && previous.header.state === json ? null : json,
            sections: {},
            index: {
                tails,
                header,
                remote: previous.remote?.open ? previous.remote : undefined,
                rows,
                groups,
                core,
                collections: collections.groups,
                chars: chars + (carry?.chars() ?? 0) + collections.chars + coreSize(core),
                position,
            },
            changes: {
                rows: changes,
                core: coreDelta(previous.core, core),
                collections: collections.changes,
                position: coreDelta(previous.position, position),
            },
        }
    }
}
