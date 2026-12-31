import { growupEffects } from './growup-definition-index.js'
import { compileFinishCondition, evaluateFinishCondition } from './finish-condition-engine.js'
import { normalizeGrowupCondition } from './growup-conditions.js'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure, GameError } from './handlers/common.js'
import { cultivationScore } from './growup-score.js'
import { growupEndingMatchesTrial } from './growup-ending.js'
import { awardGrowupEnding } from './growup-ending-rewards.js'

const policy = JSON.parse(fs.readFileSync(new URL('../configs/growup-permanent-policy.json', import.meta.url)))
const uint = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const fail = (ok, text) => ensure(ok, text, ErrorCode.GameConfig)
const list = (v) =>
    String(v ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
fail(
    policy.version === 3 &&
        policy.officiallyVerified === false &&
        policy.defaultLevel === 0 &&
        policy.systemSelection === 'validated-current-cultivation-model' &&
        policy.unlockModel === 'table-ending-count-ending-or-assistant',
    'Invalid permanent cultivation policy',
)
const models = new WeakMap()
export function permanentModel(system, id) {
    let cache = models.get(system)
    if (!cache) models.set(system, (cache = new Map()))
    if (cache.has(id)) return cache.get(id)
    const config = system.config(id),
        aids = new Set(
            system.tables
                .get('game_events_cul_assist')
                .filter((x) => x.systemId === id)
                .map((x) => x.assistId),
        ),
        attrs = new Set(
            system.tables
                .get('game_events_cul_attr')
                .filter((x) => x.systemId === id)
                .map((x) => x.AttrId),
        ),
        groups = new Map()
    fail(
        aids.size > 0 && attrs.size > 0 && uint(config.maxAttr) && config.maxAttr > 0,
        'Missing permanent cultivation model',
    )
    for (const row of system.tables.get('game_events_cul_excultivation').filter((x) => x.eventsid === id)) {
        const unlockProgram = compileFinishCondition(normalizeGrowupCondition(row.unlockcondition), {
            target: 1,
            scope: 'cultivation-permanent',
            resolve(tokens) {
                const [kind, owner, value] = tokens
                return tokens.length === 3 &&
                    [80003, 80004, 80010].includes(kind) &&
                    owner === id &&
                    uint(value) &&
                    value > 0 &&
                    (kind !== 80010 || aids.has(value))
                    ? { target: 1 }
                    : null
            },
        })
        ensure(unlockProgram.supported, 'Unsupported permanent cultivation unlock rule', ErrorCode.FunctionClosed)
        fail(uint(row.type) && row.type > 0 && uint(row.lvl), 'Invalid permanent cultivation row identity')
        // Level0 is a real no-effect, unpaid level even after the companion
        // is unlocked. Official10421 keeps it until the first paid10420.
        if (row.lvl === 0) fail(!row.cost && !row.effect, 'Invalid zero-level cultivation row')
        const cost = row.lvl === 0 ? [] : String(row.cost).split('#').map(Number)
        fail(
            row.lvl === 0 ||
                (cost.length === 3 && cost[0] === 10 && uint(cost[1]) && cost[1] > 0 && uint(cost[2]) && cost[2] > 0),
            'Invalid permanent cultivation cost',
        )
        const attribute = {},
            bond = {},
            initialEffectIds = []
        for (const effectId of list(row.effect)) {
            const effect = growupEffects(system.tables).get(effectId)
            fail(effect, 'Missing permanent cultivation effect')
            ensure(
                [1, 3, 10, 13, 32, 53].includes(effect.type),
                'Unsupported permanent cultivation effect',
                ErrorCode.FunctionClosed,
            )
            if (![3, 13].includes(effect.type)) {
                initialEffectIds.push(effectId)
                continue
            }
            for (const text of String(effect.param).split('|')) {
                const tuple = text.split('#').map(Number),
                    [target, value, mode] = tuple
                fail(
                    tuple.length === 3 &&
                        tuple.every(uint) &&
                        mode === 0 &&
                        (effect.type === 3 ? attrs : aids).has(target),
                    'Invalid permanent cultivation effect tuple',
                )
                const values = effect.type === 3 ? attribute : bond
                values[target] = (values[target] ?? 0) + value
                fail(uint(values[target]), 'Permanent cultivation effect overflow')
            }
        }
        let group = groups.get(row.type)
        if (!group) groups.set(row.type, (group = { type: row.type, assistant: 0, rows: new Map() }))
        fail(!group.rows.has(row.lvl), 'Ambiguous permanent cultivation level')
        group.rows.set(row.lvl, {
            id: row.id,
            level: row.lvl,
            cost,
            attribute,
            bond,
            initialEffectIds,
            effectIds: list(row.effect),
            unlockProgram,
            unlockCondition: row.unlockcondition,
        })
    }
    fail(groups.size > 0, 'Missing permanent cultivation levels')
    for (const group of groups.values()) {
        const levels = [...group.rows.keys()].sort((a, b) => a - b)
        fail(levels.length > 1 && levels.every((v, i) => v === i), 'Discontinuous permanent cultivation levels')
        group.max = levels.at(-1)
        const leaves = group.rows.get(0).unlockProgram.leaves
        group.assistant = leaves.length === 1 && leaves[0].tokens[0] === 80010 ? leaves[0].tokens[2] : 0
    }
    const model = {
        config,
        systemId: id,
        endingIds: new Set(
            system.tables
                .get('game_events_cul_end')
                .filter((row) => row.systemId === id)
                .map((row) => row.endingId),
        ),
        aids,
        attrs,
        groups,
        fingerprint: digest(
            [...groups.values()].map((g) => ({ type: g.type, assistant: g.assistant, rows: [...g.rows.values()] })),
        ),
    }
    cache.set(id, model)
    return model
}
// LOCAL runs and a validated login baseline share the same table predicates.
// Imported endings do not become replayable run or payment receipts.
export function permanentRowUnlocked(model, ledger, row) {
    if (!ledger || !row) return false
    const endings = new Set(ledger.captured?.endingIds ?? [])
    for (const receipt of Object.values(ledger.endings))
        if (model.endingIds.has(receipt.ending_id)) endings.add(receipt.ending_id)
    return (
        evaluateFinishCondition(row.unlockProgram, ({ tokens: [kind, , value] }) => {
            const unlocked =
                kind === 80010
                    ? ledger.unlocked.includes(value)
                    : kind === 80003
                      ? endings.size >= value
                      : endings.has(value)
            return unlocked ? 1 : 0
        }).complete === true
    )
}
export function permanentGroupUnlocked(model, ledger, group) {
    return permanentRowUnlocked(model, ledger, group.rows.get(0))
}
const warnedModels = new WeakMap()
function optionalModel(system, id) {
    // Only the new static-model compiler is optional. Ledger, codec and persistence errors must propagate.
    try {
        return permanentModel(system, id)
    } catch (error) {
        if (
            !(error instanceof GameError) ||
            ![ErrorCode.GameConfig, ErrorCode.FunctionClosed, ErrorCode.GrowUpConfNoExist].includes(error.code)
        )
            throw error
        let seen = warnedModels.get(system)
        if (!seen) warnedModels.set(system, (seen = new Set()))
        const key = `${id}:${error.code}:${error.message}`
        if (!seen.has(key)) {
            seen.add(key)
            console.warn(
                '[growup-permanent]',
                JSON.stringify({ event: 'unsupported-model-skipped', system: id, reason: error.message }),
            )
        }
        return null
    }
}
function guid(value, owner) {
    fail(typeof value === 'string' && /^\d+$/.test(value), 'Missing cultivation ending run GUID')
    const n = BigInt(value)
    fail(
        n > 0n && n <= 0xffffffffffffffffn && n >> 32n === BigInt(owner) && (n & 0xffffffffn) > 0n,
        'Foreign or invalid cultivation ending run GUID',
    )
    return String(n)
}
// Table and display checks also apply to imported 10400 ending books.
// They alone are never proof of a locally completed run.
function validateEndingBookRow(system, id, record) {
    const model = permanentModel(system, id),
        ending = system.tables.get('game_events_cul_end').find((x) => x.systemId === id && x.endingId === record?.id)
    fail(
        ending &&
            Array.isArray(record.starting_ids) &&
            record.starting_ids.length > 0 &&
            new Set(record.starting_ids).size === record.starting_ids.length &&
            record.starting_ids.every((x) =>
                system.tables.get('game_events_cul_starting').some((s) => s.systemId === id && s.startingId === x),
            ),
        'Incomplete cultivation ending opening provenance',
    )
    fail(
        Array.isArray(record.attrs) &&
            record.attrs.length === model.attrs.size &&
            new Set(record.attrs.map((x) => x.attr_id)).size === model.attrs.size &&
            record.attrs.every(
                (x) => model.attrs.has(x.attr_id) && uint(x.attr_value) && x.attr_value <= model.config.maxAttr,
            ),
        'Incomplete cultivation ending attributes',
    )
    fail(
        Array.isArray(record.chrs) &&
            new Set(record.chrs.map((x) => x.assist_char_id)).size === record.chrs.length &&
            record.chrs.every(
                (x) =>
                    model.aids.has(x.assist_char_id) &&
                    uint(x.bond) &&
                    (x.is_bond_train === undefined || typeof x.is_bond_train === 'boolean'),
            ),
        'Invalid cultivation ending companions',
    )
    fail(Array.isArray(record.trails) && record.trails.length === 3, 'Incomplete cultivation ending examinations')
    const phases = new Set(),
        difficulties = new Set()
    for (const result of record.trails) {
        const trial = system.tables
            .get('game_events_cul_trial')
            .find((x) => x.systemId === id && x.trialId === result.trail_id)
        fail(
            trial &&
                uint(trial.difficult) &&
                [1, 2, 3].includes(trial.phase) &&
                !phases.has(trial.phase) &&
                uint(result.star) &&
                result.star >= 1 &&
                result.star <= 3,
            'Invalid cultivation ending examination',
        )
        phases.add(trial.phase)
        difficulties.add(trial.difficult)
        fail(
            ((typeof result.score === 'string' && /^\d+$/.test(result.score)) ||
                (Number.isSafeInteger(result.score) && result.score >= 0)) &&
                BigInt(result.score) <= 0xffffffffffffffffn,
            'Invalid cultivation ending examination score',
        )
        if (trial.phase === 3)
            fail(
                growupEndingMatchesTrial(system.tables, ending, trial),
                'Cultivation ending does not match final examination',
            )
    }
    fail(difficulties.size === 1, 'Cultivation ending mixes examination difficulties')
    return ending
}
function snapshotIdentity(system, id, record, owner, completion) {
    const ending = validateEndingBookRow(system, id, record)
    const guids = new Set(record.trails.map((result) => guid(result.guid, owner)))
    fail(guids.size === 1, 'Cultivation ending mixes different runs')
    if (completion)
        fail(
            completion.systemId === id &&
                completion.endingId === record.id &&
                completion.runGuid === [...guids][0] &&
                Array.isArray(completion.completedBefore) &&
                completion.completedBefore.every((endingId) =>
                    system.tables
                        .get('game_events_cul_end')
                        .some((row) => row.systemId === id && row.endingId === endingId),
                ),
            'Cultivation ending completion provenance differs',
        )
    // Attribute history remains reconstructible. History counts require the
    // exact pre-finish set attested by this system's real finish return object;
    // the merged legacy book alone cannot establish the original time order.
    ensure(
        !ending.condition ||
            String(ending.condition)
                .split('|')
                .every((text) => {
                    const [kind, activity] = text.split('#').map(Number)
                    return ([80001, 80009].includes(kind) || (kind === 80003 && !!completion)) && activity === id
                }),
        'Unsupported historical cultivation ending condition',
        ErrorCode.FunctionClosed,
    )
    ensure(
        system.condition(ending.condition, {
            growup_train_attr: record.attrs,
            ...(completion
                ? { end_data: { complete_end: completion.completedBefore.map((endingId) => ({ id: endingId })) } }
                : {}),
        }),
        'Cultivation ending conditions not met',
        ErrorCode.CultEndNotComplete,
    )
    cultivationScore(system, id, record) // Validate the full score inputs, never require equality to migrated historical top_rating.
    return {
        run_guid: [...guids][0],
        ending_id: record.id,
        assist_ids: record.chrs.map((x) => x.assist_char_id).sort((a, b) => a - b),
    }
}
function checkedLedger(system, entry, id, owner) {
    const ledger = entry.growupPermanent
    if (ledger === undefined) return null
    const model = permanentModel(system, id)
    fail(
        object(ledger) &&
            [1, 2].includes(ledger.version) &&
            (ledger.version === 1 || object(ledger.base_levels)) &&
            ledger.owner_id === owner &&
            Array.isArray(ledger.unlocked) &&
            object(ledger.levels) &&
            object(ledger.endings) &&
            object(ledger.upgrades) &&
            object(ledger.migration) &&
            ledger.migration.version === 1 &&
            typeof ledger.migration.done === 'boolean' &&
            Array.isArray(ledger.migration.skipped),
        'Invalid permanent cultivation ledger',
    )
    fail(
        new Set(ledger.unlocked).size === ledger.unlocked.length && ledger.unlocked.every((x) => model.aids.has(x)),
        'Invalid permanent cultivation roster',
    )
    const captured = ledger.captured
    if (captured !== undefined) {
        const book = new Set((entry.growup?.end_data?.complete_end ?? []).map((row) => row.id))
        fail(
            ledger.version === 2 &&
                captured?.version === 1 &&
                captured.systemId === id &&
                Array.isArray(captured.assistants) &&
                new Set(captured.assistants).size === captured.assistants.length &&
                Array.isArray(captured.endingIds) &&
                captured.endingIds.every((value) => model.endingIds.has(value) && book.has(value)) &&
                object(captured.levels) &&
                Object.entries(captured.levels).every(
                    ([key, value]) => uint(value) && value > 0 && ledger.base_levels[key] === value,
                ),
            'Invalid captured cultivation baseline',
        )
    }
    const witnesses = new Set(captured?.assistants)
    for (const [key, receipt] of Object.entries(ledger.endings)) {
        fail(
            guid(key, owner) === key &&
                object(receipt) &&
                receipt.run_guid === key &&
                ['trial-completion', 'sweep-completion', 'legacy-ending'].includes(receipt.source) &&
                uint(receipt.source === 'legacy-ending' ? receipt.observed_at : receipt.earned_at) &&
                Array.isArray(receipt.assist_ids) &&
                new Set(receipt.assist_ids).size === receipt.assist_ids.length &&
                receipt.assist_ids.every((x) => model.aids.has(x)) &&
                system.tables
                    .get('game_events_cul_end')
                    .some((x) => x.systemId === id && x.endingId === receipt.ending_id),
            'Invalid permanent cultivation ending receipt',
        )
        for (const x of receipt.assist_ids) witnesses.add(x)
    }
    fail(
        witnesses.size === ledger.unlocked.length && ledger.unlocked.every((x) => witnesses.has(x)),
        'Permanent cultivation roster has no completion source',
    )
    for (const [key, level] of Object.entries(ledger.levels)) {
        const group = model.groups.get(Number(key))
        fail(
            String(Number(key)) === key &&
                group &&
                permanentGroupUnlocked(model, ledger, group) &&
                uint(level) &&
                level >= (ledger.version === 1 ? 1 : ledger.base_levels[key]) &&
                group.rows.has(level),
            'Invalid permanent cultivation level',
        )
    }
    if (ledger.version === 2)
        fail(
            Object.keys(ledger.base_levels).length === Object.keys(ledger.levels).length &&
                Object.entries(ledger.base_levels).every(
                    ([type, base]) =>
                        Object.hasOwn(ledger.levels, type) &&
                        (captured ? base === (captured.levels[type] ?? 0) : [0, 1].includes(base)),
                ),
            'Invalid permanent cultivation preserved starting levels',
        )
    for (const group of model.groups.values())
        fail(
            permanentGroupUnlocked(model, ledger, group) === Object.hasOwn(ledger.levels, group.type),
            'Permanent cultivation default level is inconsistent',
        )
    const payments = new Map()
    for (const [key, paid] of Object.entries(ledger.upgrades)) {
        fail(
            key.length > 0 &&
                key.length <= 256 &&
                object(paid) &&
                (paid.version === 1 || (ledger.version === 2 && paid.version === 2)) &&
                model.groups.has(paid.type) &&
                uint(paid.from) &&
                paid.from >= (paid.version === 1 ? 1 : 0) &&
                paid.to === paid.from + 1 &&
                model.groups.get(paid.type).rows.has(paid.to) &&
                uint(paid.currency) &&
                paid.currency > 0 &&
                uint(paid.amount) &&
                paid.amount > 0 &&
                uint(paid.time),
            'Invalid permanent cultivation payment receipt',
        )
        const rows = payments.get(paid.type) ?? []
        rows.push(paid)
        payments.set(paid.type, rows)
    }
    for (const group of model.groups.values()) {
        const rows = (payments.get(group.type) ?? []).sort((a, b) => a.from - b.from)
        const base = ledger.version === 1 ? 1 : (ledger.base_levels[group.type] ?? 0)
        fail(
            rows.length === (ledger.levels[group.type] ?? base) - base && rows.every((r, i) => r.from === i + base),
            'Permanent cultivation level has no payment chain',
        )
    }
    return ledger
}
function fresh(owner) {
    return {
        version: 2,
        base_levels: {},
        owner_id: owner,
        unlocked: [],
        levels: {},
        endings: {},
        upgrades: {},
        migration: { version: 1, done: false, skipped: [] },
    }
}
// Preserve all existing levels and payments. Version 1 alone had a free
// first level. A captured starting level has its own independent proof.
function editableLedger(previous, owner) {
    const ledger = previous ? structuredClone(previous) : fresh(owner)
    if (ledger.version === 1) {
        ledger.base_levels = Object.fromEntries(Object.keys(ledger.levels).map((key) => [key, 1]))
        ledger.version = 2
    }
    return ledger
}
// 10400 stores one best result per ending, with separate examination
// identifiers. Do not turn those identifiers into local run receipts.
export function importGrowupBook(system, entry, id, data, owner, skipped) {
    const records = data?.end_data?.complete_end
    if (!records?.length || entry.growup || entry.growupPermanent) return
    const book = new Map()
    for (const row of records) {
        try {
            validateEndingBookRow(system, id, row)
            fail(
                /^\d{1,16}$/.test(row.top_rating) && Number.isSafeInteger(Number(row.top_rating)),
                'Invalid captured ending score',
            )
            const old = book.get(row.id)
            if (!old || BigInt(row.top_rating) > BigInt(old.top_rating)) book.set(row.id, row)
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            skipped.push(`养成活动 ${id} 的结局 ${row?.id}（${error.message}）`)
        }
    }
    if (!book.size) return
    const g = system.fresh(id)
    g.end_data.complete_end = [...book.values()]
    const starts = new Set()
    for (const win of data.final_wins ?? []) {
        if (
            starts.has(win.starting_id) ||
            !win.finish_ends?.length ||
            !win.finish_ends.every((key) => book.get(key)?.starting_ids.includes(win.starting_id)) ||
            !/^\d{1,16}$/.test(win.score) ||
            !Number.isSafeInteger(Number(win.score)) ||
            !Array.isArray(win.assist_chars) ||
            !win.assist_chars.every((ch) => permanentModel(system, id).aids.has(ch.assist_char_id) && uint(ch.bond))
        ) {
            skipped.push(`养成活动 ${id} 的开局成绩 ${win.starting_id}（无法与结局核对）`)
            continue
        }
        starts.add(win.starting_id)
        g.final_wins.push(win)
    }
    entry.growup = g
    // This new account has no local runs to migrate. A real future
    // completion still follows commitPermanentEnding and all its checks.
    const ledger = fresh(owner)
    ledger.migration.done = true
    entry.growupPermanent = ledger
}
// GlobalData replaces 10426 by activity and merges 10421 by (activity,type).
// Only called while constructing a new account from the login segment.
export function importPermanentProgress(catalog, entries, rosters, syncs, owner, skipped) {
    if (!policy.captureImport?.userApproved || (!rosters.length && !syncs.length)) return
    for (const row of catalog.rows) {
        if (row.type !== 60) continue
        const roster = rosters.findLast((x) => x.activity_id === row.id)
        const levels = new Map()
        for (const message of syncs)
            if (message.activity_id === row.id)
                for (const item of message.datas ?? []) levels.set(item.type, item.level ?? 0)
        if (!roster && !levels.size) continue
        const model = optionalModel(catalog.growup, row.systemId)
        if (!model) {
            skipped.push(`养成活动 ${row.id}（当前局外培养配置不支持）`)
            continue
        }
        const entry = catalog.entry({ activities: entries }, row.id)
        const ledger = fresh(owner)
        const report = (kind, id) => skipped.push(`养成活动 ${row.id} 的${kind} ${id}（不符合当前配置或解锁条件）`)
        for (const id of new Set(roster?.excultivation_assist_chars ?? [])) {
            if (model.aids.has(id)) ledger.unlocked.push(id)
            else report('益友', id)
        }
        const captured = (ledger.captured = {
            version: 1,
            systemId: row.systemId,
            assistants: [...ledger.unlocked],
            levels: {},
            endingIds: (entry.growup?.end_data?.complete_end ?? []).map((x) => x.id),
        })
        ledger.migration.done = true
        openPermanentGroups(model, ledger)
        for (const [type, level] of levels) {
            if (level === 0) continue
            const group = model.groups.get(type)
            if (
                !group ||
                !uint(level) ||
                !group.rows.has(level) ||
                !Object.hasOwn(ledger.levels, type) ||
                !permanentRowUnlocked(model, ledger, group.rows.get(level))
            ) {
                report('培养等级', type)
                continue
            }
            captured.levels[type] = level
            ledger.base_levels[type] = level
            ledger.levels[type] = level
        }
        entry.growupPermanent = ledger
        checkedLedger(catalog.growup, entry, row.systemId, owner)
    }
}
function openPermanentGroups(model, ledger) {
    for (const group of model.groups.values())
        if (permanentGroupUnlocked(model, ledger, group) && !Object.hasOwn(ledger.levels, group.type)) {
            ledger.levels[group.type] = 0
            ledger.base_levels[group.type] = 0
        }
}

export function permanentState(system, entry, id, owner) {
    return checkedLedger(system, entry, id, owner)
}
function addReceipt(model, ledger, info, source, now) {
    const old = ledger.endings[info.run_guid]
    if (old) {
        fail(
            old.ending_id === info.ending_id && JSON.stringify(old.assist_ids) === JSON.stringify(info.assist_ids),
            'Cultivation run ending identity changed',
        )
        return false
    }
    ledger.endings[info.run_guid] = {
        ...info,
        source,
        ...(source === 'legacy-ending' ? { observed_at: now } : { earned_at: now }),
    }
    ledger.unlocked = [...new Set([...ledger.unlocked, ...info.assist_ids])].sort((a, b) => a - b)
    openPermanentGroups(model, ledger)
    return true
}
// Only call from owned writable protocol transactions, never generic snapshot/ensure or Store.read.
export function preparePermanent(system, entry, id, owner, now) {
    fail(Number.isSafeInteger(owner) && owner > 0 && uint(now), 'Invalid permanent cultivation owner or time')
    const model = permanentModel(system, id),
        previous = checkedLedger(system, entry, id, owner)
    if (previous?.migration.done && previous.version === 2) return previous
    const ledger = editableLedger(previous, owner),
        candidates = []
    if (ledger.migration.done) {
        entry.growupPermanent = ledger
        return ledger
    }
    const records = entry.growup?.end_data?.complete_end
    if (records !== undefined && !Array.isArray(records))
        ledger.migration.skipped.push({ reason: 'invalid legacy ending list' })
    else
        for (const record of records ?? []) {
            try {
                candidates.push(snapshotIdentity(system, id, record, owner))
            } catch (error) {
                ledger.migration.skipped.push({ ending_id: record?.id ?? 0, reason: error.message })
            }
        }
    for (const info of candidates) {
        if (candidates.filter((x) => x.run_guid === info.run_guid).length > 1) {
            ledger.migration.skipped.push({ ending_id: info.ending_id, reason: 'ambiguous legacy run GUID' })
            continue
        }
        try {
            addReceipt(model, ledger, info, 'legacy-ending', now)
        } catch (error) {
            ledger.migration.skipped.push({ ending_id: info.ending_id, reason: error.message })
        }
    }
    ledger.migration.done = true
    if (ledger.migration.skipped.length)
        console.warn(
            '[growup-permanent]',
            JSON.stringify({
                event: 'legacy-history-not-backfilled',
                activity: id,
                owner,
                reasons: ledger.migration.skipped,
            }),
        )
    entry.growupPermanent = ledger
    return ledger
}
export function permanentPayload(system, entry, id, owner) {
    const model = permanentModel(system, id),
        ledger = checkedLedger(system, entry, id, owner)
    return {
        roster: { activity_id: id, excultivation_assist_chars: ledger?.unlocked ?? [] },
        levels: {
            activity_id: id,
            datas: [...model.groups.keys()]
                .sort((a, b) => a - b)
                .map((type) => ({ type, level: ledger?.levels[type] ?? 0 })),
        },
    }
}
export function pushPermanent(c, catalog, { migrate = true } = {}) {
    const levels = []
    for (const row of catalog.rows.filter((x) => x.type === 60)) {
        if (!optionalModel(catalog.growup, row.systemId)) continue
        const entry = catalog.entry(c.state, row.id)
        if (migrate) preparePermanent(catalog.growup, entry, row.systemId, c.id, c.now)
        const value = permanentPayload(catalog.growup, entry, row.systemId, c.id)
        levels.push({ ...value.levels, activity_id: row.id })
        c.pushBefore('CSProtoSyncGrowupExcultivationAssistCharData', { ...value.roster, activity_id: row.id })
    }
    c.pushBefore('CSProtoSyncGrowupExcultivationData', { data: levels })
}
export function commitPermanentEnding(c, catalog, row, entry, snapshot, source) {
    fail(['trial-completion', 'sweep-completion'].includes(source), 'Invalid permanent cultivation source')
    const model = optionalModel(catalog.growup, row.systemId)
    if (!model) return false
    const completion = catalog.growup.endingCompletionProof(snapshot, entry.growup)
    fail(completion, 'Cultivation ending completion provenance is missing or stale')
    const info = snapshotIdentity(catalog.growup, row.systemId, snapshot, c.id, completion)
    fail(
        info.run_guid === guid(entry.growup.guid, c.id) &&
            entry.growup.cur_stage === 4 &&
            entry.growup.cur_growup_trail_stage === 4,
        'Cultivation ending is not committed',
    )
    // Register this completion before migration sees the just-merged best snapshot.
    let ledger = checkedLedger(catalog.growup, entry, row.systemId, c.id)
    ledger = editableLedger(ledger, c.id)
    addReceipt(model, ledger, info, source, c.now)
    entry.growupPermanent = ledger
    awardGrowupEnding(c, catalog, row, entry, ledger.endings[info.run_guid], snapshot, completion)
    preparePermanent(catalog.growup, entry, row.systemId, c.id, c.now)
    pushPermanent(c, catalog, { migrate: false })
}
