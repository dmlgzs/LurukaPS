// Ordered metadata for SQL parameters. Unknown fields remain in the legacy
// shell. A SQL NULL means absent, while a JSON null is stored as text.
import { publicProfile } from './public-profile.js'
const fields = []
function define(owner, type, names) {
    for (const pair of names.split(' ')) {
        const [field, column = field] = pair.split(':')
        fields.push({ owner, type, field, column })
    }
}
define(
    'basic',
    'integer',
    'zone_id sex lv exp regtm:regtm_s language gold diamond home_lv skip_guide nest_guide_finish last_change_name_time:last_change_name_time_s show_case show_case_id',
)
define('basic', 'flag', 'is_created')
define('basic', 'text', 'name sign account:account_name')
define('basic', 'json', 'wardrobe birthday stand_plates scene_showcase lock_system')
define('player', 'json', 'guide_infos settings home_settings custom_options')
define(
    'world',
    'integer',
    'weather status mount_status world_time:world_time_s world_time_updated_at:world_time_updated_at_s',
)
define('world', 'text', 'status_arg')
define('root', 'integer', 'chatWorldRoom:chat_room schema:state_schema')
define('root', 'json', 'staminaRecovery:stamina_recovery')
define('attributes', 'json', 'other_attrs presence')
define('attributes', 'text', 'stamina')
define('attributes', 'integer', 'stamina_at_s')
define('source', 'text', 'clientVersion:schema_source')
define('source', 'integer', 'schemaVersion:starter_version')
define('source', 'text', 'mode:starter_mode')
define('meta', 'json', 'allocators world_context basic_extra')
const allocatorKeys =
    'petGuidAllocation nextItemGuid nextSummonSequence nextEssenceGuid nextCombatRuntimeEpoch nextCatchKey nextSimpleProductGuid nextOrnamentGuid nextNpcDuelGeneration nextPetSequence nextVehicleGuid nextCultTrialInstanceId nextStoryCampaignInstanceId nextEggGuid nextServerElementTempId nextAbyssInstanceId nextLocalStoryVoteId'.split(
        ' ',
    )
const contextKeys =
    'client_loaded eventEpoch fall_recovery last_mount_action last_point_ack loaded_at map_load_finished mountSyncVersion pause unlockAllMaps mountActionLifecycle bulletSourceEpoch'.split(
        ' ',
    )
// A field journal owns individual context members. Complete the SQL JSON
// column from the pinned baseline, never from unrelated mutable draft fields.
export function completeRequestContext(before, after, source, paths) {
    for (const [prefix, keys] of [
        ['world', contextKeys],
        ['', allocatorKeys],
    ]) {
        const name = (key) => (prefix ? prefix + '.' + key : key)
        if (paths.some((path) => keys.some((key) => path.startsWith(name(key) + '.'))))
            throw Error('Request context journal requires complete member fields')
        if (!paths.some((path) => keys.some((key) => path === name(key)))) continue
        const original = prefix ? (source[prefix] ?? {}) : source,
            old = prefix ? (before[prefix] ??= {}) : before,
            next = prefix ? (after[prefix] ??= {}) : after
        for (const key of keys) {
            if (Object.hasOwn(original, key)) old[key] = original[key]
            if (!paths.includes(name(key)) && Object.hasOwn(original, key)) next[key] = original[key]
        }
    }
}

function take(root, keys) {
    let result
    for (const k of keys)
        if (Object.hasOwn(root, k)) {
            result ??= {}
            result[k] = root[k]
            delete root[k]
        }
    return result
}
function merge(root, chunk) {
    if (!chunk) return
    for (const [k, v] of Object.entries(chunk)) {
        if (!root || Object.hasOwn(root, k)) throw Error('Duplicate player field ' + k)
        Object.defineProperty(root, k, { value: v, writable: true, configurable: true, enumerable: true })
    }
}

export const isContextField = (name) => contextKeys.includes(name)
export const isCoreField = (name, owner) =>
    fields.some((f) => f.owner === owner && f.field === name) || (owner === 'root' && allocatorKeys.includes(name))
// The columns that describe basic_info and the balances mirrored from it.
export const walletColumns = fields.flatMap(({ owner, field }, i) =>
    owner === 'basic' || owner === 'attributes' || field === 'basic_extra' ? i : [],
)
export const coreColumns = fields.map((f) => f.column)
export function requestCoreSources(changes) {
    const paths = []
    for (let i = 0; i < (changes?.length ?? 0); i += 2) {
        const field = fields[changes[i]]
        if (!field) {
            paths.push('*')
            continue
        }
        if (field.owner === 'basic') paths.push('player.basic_info.' + field.field)
        else if (field.owner === 'player') paths.push('player.' + field.field)
        else if (field.owner === 'world') paths.push('world.' + field.field)
        else if (field.owner === 'root') paths.push(field.field)
        else if (field.owner === 'source') paths.push('starterProfile')
        else if (field.owner === 'attributes') paths.push('player.attr_infos')
        else if (field.field === 'world_context') paths.push('world')
        else if (field.field === 'basic_extra') paths.push('player.basic_info')
        else if (field.field === 'allocators') paths.push(...allocatorKeys)
        else paths.push('*')
    }
    return paths
}
// Offline verification and export can open an older v5 file read-only.
// Missing original columns still indicate a damaged schema.
export const starterColumns = { starter_version: 'INTEGER', starter_mode: 'TEXT' }
export function storedCoreColumns(db) {
    const present = new Set(db.prepare("SELECT name FROM pragma_table_info('players')").pluck().all())
    return coreColumns.filter((name) => !Object.hasOwn(starterColumns, name) || present.has(name))
}
const contextColumn = coreColumns.indexOf('world_context')
export function movementCore(previous, world) {
    const context = JSON.stringify(take({ ...world }, contextKeys)) ?? null
    if (context === previous[contextColumn]) return previous
    const next = previous.slice()
    next[contextColumn] = context
    return next
}
const allocatorColumn = coreColumns.indexOf('allocators')
export const isAllocator = (name) => allocatorKeys.includes(name)
// Every allocator shares one column.
export function allocatorCore(previous, state) {
    const kept = {}
    for (const key of allocatorKeys) if (Object.hasOwn(state, key)) kept[key] = state[key]
    const value = Object.keys(kept).length ? JSON.stringify(kept) : null
    if (value === previous[allocatorColumn]) return previous
    const next = previous.slice()
    next[allocatorColumn] = value
    return next
}
export const profileColumns = fields
    .filter((f) => f.owner === 'basic' || f.column === 'basic_extra')
    .map((f) => f.column)
export const coreSize = (values) => values.reduce((n, value) => n + (typeof value === 'string' ? value.length : 8), 0)

export function createCore(db) {
    db.exec(
        'ALTER TABLE accounts ADD COLUMN public_uid TEXT; CREATE UNIQUE INDEX public_uid_unique ON accounts(public_uid) WHERE public_uid IS NOT NULL',
    )
    for (const { column, type } of fields) {
        const declaration =
            type === 'json'
                ? 'TEXT CHECK(' + column + ' IS NULL OR json_valid(' + column + '))'
                : type === 'text'
                  ? 'TEXT'
                  : type === 'flag'
                    ? 'INTEGER CHECK(' + column + ' IN (0,1))'
                    : 'INTEGER'
        db.exec('ALTER TABLE players ADD COLUMN ' + column + ' ' + declaration)
    }
}
export function removeCore(db) {
    if (db.prepare('SELECT 1 FROM accounts WHERE public_uid IS NOT NULL LIMIT 1').get())
        throw Error('Cannot export assigned public UIDs to v4')
    db.exec('DROP INDEX public_uid_unique; ALTER TABLE accounts DROP COLUMN public_uid')
    for (const name of storedCoreColumns(db)) db.exec('ALTER TABLE players DROP COLUMN ' + name)
}
const wallet = ['', 'diamond', 'gold', 'stamina']
function partition(attrs, basic) {
    const presence = [],
        other_attrs = []
    let stamina, stamina_at_s
    for (const [at, row] of attrs.entries()) {
        const id = row.attr_id,
            key = wallet[id]
        if (
            id === 200030 &&
            typeof row.attr_val === 'string' &&
            Number.isSafeInteger(Number(row.attr_val)) &&
            String(Number(row.attr_val)) === row.attr_val
        ) {
            if (stamina_at_s !== undefined) throw Error('Duplicate stamina clock')
            const { attr_val, ...shape } = row
            presence.push({ at, atId: id, shape })
            stamina_at_s = Number(attr_val)
            continue
        }
        if (!Number.isInteger(id) || !key) {
            other_attrs.push(row)
            continue
        }
        const { attr_val, ...shape } = row
        if (typeof attr_val !== 'string' || presence.some((p) => p.atId === id))
            throw Error('Invalid currency attribute ' + id)
        if (id === 3) stamina = attr_val
        else if (String(basic?.[key]) !== attr_val) throw Error('Currency mirror mismatch ' + key)
        presence.push({ at, atId: id, shape })
    }
    return { other_attrs, presence, stamina, stamina_at_s }
}
function owners(root) {
    return {
        root,
        player: root.player,
        basic: root.player?.basic_info,
        world: root.world,
        source: root.starterProfile,
        meta: {},
        attributes: {},
    }
}
export function packCore(root) {
    // root is already detached by packCollections. Never modify borrowed children.
    if (root.player && typeof root.player === 'object') {
        root.player = { ...root.player }
        if (root.player.basic_info) root.player.basic_info = { ...root.player.basic_info }
    }
    if (root.world) root.world = { ...root.world }
    if (root.starterProfile && typeof root.starterProfile === 'object' && !Array.isArray(root.starterProfile))
        root.starterProfile = { ...root.starterProfile }
    const targets = owners(root)
    targets.meta.allocators = take(root, allocatorKeys)
    if (root.world) targets.meta.world_context = take(root.world, contextKeys)
    if (targets.basic) {
        targets.meta.basic_extra = targets.basic
        root.player.basic_info = {}
    }
    const info = root.player?.attr_infos
    if (Array.isArray(info?.attrs)) {
        targets.attributes = partition(info.attrs, targets.basic)
        root.player.attr_infos = { ...info }
        delete root.player.attr_infos.attrs
    }
    return fields.map(({ owner, field, type }) => {
        const value = targets[owner]?.[field]
        if (value === undefined) return null
        if (
            type === 'integer'
                ? !Number.isSafeInteger(value)
                : type === 'flag'
                  ? typeof value !== 'boolean'
                  : type === 'text'
                    ? typeof value !== 'string'
                    : false
        )
            return null
        delete targets[owner][field]
        return type === 'json' ? JSON.stringify(value) : type === 'flag' ? Number(value) : value
    })
}
function hydrate(target, { field, type }, v) {
    if (v == null) return
    if (!target || Object.hasOwn(target, field)) throw Error('Invalid v5 player field ' + field)
    target[field] = type === 'json' ? JSON.parse(v) : type === 'flag' ? Boolean(v) : v
}
export function restoreCore(state, values) {
    const targets = owners(state)
    for (const [i, f] of fields.entries()) hydrate(targets[f.owner], f, values[i])
    merge(targets.basic, targets.meta.basic_extra)
    merge(state, targets.meta.allocators)
    merge(state.world, targets.meta.world_context)
    const { other_attrs, presence, stamina, stamina_at_s } = targets.attributes
    if (other_attrs) {
        for (const { at, atId, shape } of presence) {
            const amount = atId === 200030 ? stamina_at_s : atId === 3 ? stamina : targets.basic[wallet[atId]]
            if (amount == null || at > other_attrs.length || atId !== shape.attr_id)
                throw Error('Invalid wallet projection')
            other_attrs.splice(at, 0, { ...shape, attr_val: String(amount) })
        }
        state.player.attr_infos.attrs = other_attrs
    }
}
export function coreBasic(row) {
    const basic = JSON.parse(row.state).player?.basic_info
    if (!basic || typeof basic !== 'object' || Array.isArray(basic)) return basic
    for (const f of fields) if (f.owner === 'basic') hydrate(basic, f, row[f.column])
    merge(basic, row.basic_extra ? JSON.parse(row.basic_extra) : null)
    return basic
}
export function coreProfile(row) {
    return publicProfile(coreBasic(row))
}
export function coreDelta(before, next) {
    const changes = []
    for (let i = 0; i < next.length; i++) if (next[i] !== before[i]) changes.push(i, next[i])
    return changes
}
// Column indices come from the schema registry. Null clears a column;
// an absent index leaves it untouched. Bound masks across all domains.
export function columnWriter(db) {
    const statements = new Map()
    function append(set, values, columns, updates) {
        for (let i = 0; i < (updates?.length ?? 0); i += 2) {
            set.push(columns[updates[i]] + '=?')
            values.push(updates[i + 1])
        }
    }
    function statementFor(table, set, where) {
        const sql = 'UPDATE ' + table + ' SET ' + set + ' WHERE ' + where
        let statement = statements.get(sql)
        if (!statement) {
            statement = db.prepare(sql)
            if (statements.size >= 64) statements.delete(statements.keys().next().value)
            statements.set(sql, statement)
        }
        return statement
    }
    function update(table, columns, updates, where, ...keys) {
        if (!updates?.length) return
        const set = [],
            values = []
        append(set, values, columns, updates)
        if (statementFor(table, set, where).run(...values, ...keys).changes !== 1)
            throw Error('Missing stored row in ' + table)
    }
    function saveHeader(id, revision, { json, changes }, coords) {
        const set = ['revision=revision+1', 'updated_at=?'],
            values = [Date.now()]
        if (json !== null) {
            set.push('state=?')
            values.push(json)
        }
        append(set, values, coreColumns, changes.core)
        append(set, values, coords, changes.position)
        return statementFor('players', set, 'account_id=? AND revision=?').run(...values, id, revision).changes === 1
    }
    return { update, saveHeader }
}
