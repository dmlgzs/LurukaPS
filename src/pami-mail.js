import { readDraftField } from './dirty-rows.js'
import { takePamiHeroChange } from './hero-change-sources.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { homeCondition } from './home-grid.js'
import { grantRewards, parseRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
import policy from '../configs/pami-mail-policy.json' with { type: 'json' }
import { ACTIVITY_SYSTEM_ID, activityValid } from './activity-access.js'
import { preparedSystemAccess, preparedSystemFlags } from './system-access.js'
import { heroView } from './roster-draft.js'
const catalogs = new WeakMap()
const warned = new Set()
function warnRejected(row, reasons) {
    const key = JSON.stringify([row.id, reasons])
    if (warned.has(key)) return
    warned.add(key)
    while (warned.size > 256) warned.delete(warned.values().next().value)
    console.warn('[pami-mail] ' + JSON.stringify({ event: 'invalid-letter-config', letter_id: row.id, reasons }))
}

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff
const terms = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map((s) => s.split('#').map(Number))
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    const groups = new Map(tables.get('pami_letter_group').map((r) => [r.id, r]))
    const categories = new Map(tables.get('pami_letter_category').map((r) => [r.id, r]))
    const texts = new Map(tables.get('pami_letter_text').map((r) => [r.id, r]))
    const replies = new Map(tables.get('pami_letter_reply').map((r) => [r.id, r]))
    const systems = new Map(tables.get('system_unlock').map((r) => [r.id, r]))
    const letters = new Map(),
        rejected = [],
        events = []
    for (const row of tables.get('pami_letter_list')) {
        const group = groups.get(row.groupId),
            category = group && categories.get(group.categoryId),
            first = texts.get(row.firstId)
        const reasons = []
        if (!group || !category) reasons.push('missing group/category')
        if (group && !uint(group.heroId)) reasons.push('invalid sender configuration ID')
        if (!first || first.letterId !== row.id) reasons.push('missing/mismatched first text')
        for (const text of texts.values()) {
            if (text.letterId !== row.id || !text.reward) continue
            try {
                for (const reward of parseRewards(text.reward)) {
                    if (reward.itemtype !== 3)
                        reasons.push('text ' + text.id + ': unvalidated attachment type ' + reward.itemtype)
                    else if (!tables.find('common_item', reward.itemid))
                        reasons.push('text ' + text.id + ': missing attachment common_item ' + reward.itemid)
                }
            } catch {
                reasons.push('text ' + text.id + ': malformed attachment reward')
            }
        }
        const rules = terms(row.condition)
        if (rules.some((t) => ![13000, 12082, 2007, 32005].includes(t[0]) || t.some((v) => !Number.isSafeInteger(v))))
            reasons.push('unsupported condition')
        for (const [kind, id, ...extra] of rules)
            if (kind === 32005 && (extra.length || !tables.find('game_events', id)))
                reasons.push('missing/invalid activity condition')
        if (reasons.length) {
            rejected.push({ id: row.id, reasons })
            warnRejected(row, reasons)
            continue
        }
        if (row.type === 4) {
            events.push(row.id)
            continue
        }
        ensure(
            [2, 3].includes(row.type) && uint(row.time) && uint(row.disappear),
            'Invalid Pami letter schedule',
            ErrorCode.PamiLetterTextConfFail,
        )
        ensure(systems.has(category.systemId), 'Pami category unlock configuration missing', ErrorCode.GameConfig)
        letters.set(row.id, { ...row, group, category, first, rules })
    }
    const taskIds = new Set(),
        activityIds = new Set(),
        heroIds = new Set()
    for (const row of letters.values()) {
        for (const [kind, id] of row.rules) {
            if (kind === 2007) taskIds.add(id)
            if (kind === 32005) activityIds.add(id)
            if (kind === 13000) heroIds.add(id)
        }
    }
    const systemIds = [...new Set([...categories.values()].map((category) => category.systemId))]
    if (activityIds.size && !systemIds.includes(ACTIVITY_SYSTEM_ID)) systemIds.push(ACTIVITY_SYSTEM_ID)
    const result = {
        tables,
        letters,
        groups,
        categories,
        texts,
        replies,
        systems,
        rejected,
        events,
        systemIds,
        taskIds: [...taskIds],
        activityIds: [...activityIds],
        heroIds: [...heroIds],
    }
    catalogs.set(tables, result)
    return result
}
export function pamiCoverage(tables) {
    const d = catalog(tables)
    return {
        configured: tables.get('pami_letter_list').length,
        ordinary: d.letters.size,
        rejected: d.rejected,
        eventLetters: d.events,
    }
}
function stateData(state) {
    const data = (state.pamiMail ??= { version: 1, letters: {}, revision: 0 })
    ensure(
        data.version === 1 && data.letters && typeof data.letters === 'object' && !Array.isArray(data.letters),
        'Invalid Pami mailbox state',
        ErrorCode.GameConfig,
    )
    return data
}
function categoryUnlocked(data, state, category) {
    const system = data.systems.get(category.systemId)
    ensure(system, 'Pami category system configuration missing', ErrorCode.GameConfig)
    const prepared = preparedSystemAccess(data.tables, state, system.id)
    return prepared === undefined ? homeCondition(system.unlockCondi, state) : prepared
}
function unlocked(data, state, row) {
    return categoryUnlocked(data, state, row.category)
}
function eligible(facts, ledger, row, now, completionPolicy) {
    if (!facts.access.get(row.category.systemId)) return false
    return row.rules.every(([kind, ...p]) => {
        if (kind === 13000) {
            ensure(
                p.length === 2 && p.every((v) => v > 0),
                'Invalid Pami favorability condition',
                ErrorCode.PamiLetterTextConfFail,
            )
            const h = facts.heroes.get(p[0])
            return !!h && h.favorability_lv >= p[1]
        }
        if (kind === 2007) {
            ensure(p.length === 1 && p[0] > 0, 'Invalid Pami task condition', ErrorCode.PamiLetterTextConfFail)
            return facts.tasks.has(p[0])
        }
        if (kind === 32005) return facts.activities.has(p[0])
        ensure(p.length === 1 && p[0] > 0, 'Invalid Pami predecessor condition', ErrorCode.PamiLetterTextConfFail)
        if (completionPolicy === 'closed') return false
        const previous = ledger.letters[p[0]]
        return previous?.completed_at !== undefined && previous.completed_at <= now
    })
}
// Resolve dependencies once per observation. Never cache a player's mutable
// unlock projection or a live activity window across requests.
function deliveryFacts(data, state, now) {
    const { tables, systemIds, heroIds, taskIds, activityIds } = data
    const access =
        preparedSystemFlags(tables, state, systemIds) ??
        new Map(systemIds.map((id) => [id, homeCondition(data.systems.get(id).unlockCondi, state)]))
    const heroes = new Map()
    for (const h of heroView(state)) if (!h.trail && !h.trial && !h.is_trial && !h.abyss) heroes.set(h.conf_id, h)
    const tasks = new Set(),
        activities = new Set()
    if (taskIds.length)
        for (const row of readDraftField(state, 'taskRecords') ?? []) if (row.count > 0) tasks.add(row.task_id)
    const gate = () => access.get(ACTIVITY_SYSTEM_ID) === true
    for (const id of activityIds)
        if (activityValid(tables, tables.find('game_events', id), state, now, gate)) activities.add(id)
    const key = [
        systemIds.map((id) => Number(access.get(id))).join(','),
        heroIds.map((id) => heroes.get(id)?.favorability_lv ?? 0).join(','),
        taskIds.map((id) => Number(tasks.has(id))).join(','),
        activityIds.map((id) => Number(activities.has(id))).join(','),
    ].join('/')
    return { access, heroes, tasks, activities, key }
}
// TODO(pami-12082-official-completion): conservative local compatibility policy.
// The local condition evaluator was not recovered. Reading alone never finishes
// a letter: the displayed dialogue must end and every reachable gift must be claimed.
function completionMode(options = {}) {
    const mode = options.completionPolicy ?? policy.completionPolicy
    ensure(
        ['closed', 'conversation-and-rewards'].includes(mode),
        'Invalid Pami completion policy',
        ErrorCode.GameConfig,
    )
    return mode
}
function finishInfo(data, entry, now) {
    if (!entry.latest_read || !visible(data, entry, now)) return undefined
    const record = entry.reply.at(-1),
        text = data.texts.get(record.text_id),
        readyAt = textAvailableAt(data, entry, record)
    if (now < readyAt || (entry.read_at ?? now) < readyAt) return undefined
    if (entry.reply.some((r) => data.texts.get(r.text_id).reward && !entry.reward.includes(r.text_id))) return undefined
    let terminal = false
    if (record.record) {
        const choice = data.replies.get(record.record)
        ensure(choice?.teamId === text.teamId, 'Invalid saved Pami selected reply', ErrorCode.GameConfig)
        terminal = choice.textId === 0
    } else terminal = !text.teamId && text.isEnd === 1
    if (!terminal) return undefined
    return Math.max(
        readyAt,
        ...entry.reply.map((r) => Math.max(r.timestamp, r.reply_timestamp ?? 0)),
        entry.read_at ?? now,
        entry.reward_at ?? 0,
    )
}
function textAvailableAt(data, entry, record) {
    const text = data.texts.get(record.text_id),
        at = Math.max(entry.timestamp + data.letters.get(entry.mail_id).time, record.timestamp) + text.time
    ensure(uint(text.time) && uint(at), 'Invalid Pami text delivery time', ErrorCode.PamiLetterTextConfFail)
    return at
}
export function preparePamiMail(tables, state, now, options = {}) {
    takePamiHeroChange(state)
    ensure(uint(now), 'Invalid Pami server time', ErrorCode.GameConfig)
    const data = catalog(tables),
        ledger = stateData(state),
        mode = completionMode(options),
        facts = deliveryFacts(data, state, now),
        sig = facts.key + '/' + ledger.revision + '/' + mode
    if (ledger.observed === sig) return false
    let changed = false
    if (mode !== 'closed')
        for (const entry of Object.values(ledger.letters)) {
            if (!data.letters.has(entry.mail_id)) continue
            const completeAt = finishInfo(data, entry, now)
            if (completeAt !== undefined && entry.completed_at === undefined) {
                entry.completed_at = completeAt
                changed = true
            }
        }
    for (const row of data.letters.values()) {
        if (ledger.letters[row.id] || !eligible(facts, ledger, row, now, mode)) continue
        ensure(now + row.time <= 0xffffffff, 'Pami delivery time exhausted', ErrorCode.GameConfig)
        const hero = facts.heroes.get(row.group.heroId)
        ledger.letters[row.id] = {
            mail_id: row.id,
            hero_id: hero?.guid ?? '0',
            timestamp: now,
            latest_read: false,
            reply: [{ text_id: row.firstId, record: 0, timestamp: now }],
            reward: [],
            args: [],
        }
        options.delivered?.add(row.id)
        changed = true
    }
    if (changed) ledger.revision++
    ledger.observed = changed ? facts.key + '/' + ledger.revision + '/' + mode : sig
    return changed
}
function visible(data, entry, now) {
    const row = data.letters.get(entry.mail_id)
    ensure(row, 'Saved Pami letter configuration unavailable', ErrorCode.PamiLetterTextConfFail)
    ensure(
        uint(entry.timestamp) &&
            typeof entry.latest_read === 'boolean' &&
            Array.isArray(entry.reply) &&
            Array.isArray(entry.reward),
        'Invalid saved Pami letter',
        ErrorCode.GameConfig,
    )
    ensure(
        entry.reply.length > 0 &&
            entry.reply.every((r, index) => {
                const text = data.texts.get(r.text_id),
                    choice = r.record ? data.replies.get(r.record) : undefined,
                    previous = entry.reply[index - 1],
                    nextId = choice?.textId ?? 0
                return (
                    text?.letterId === entry.mail_id &&
                    uint(r.timestamp) &&
                    (r.reply_timestamp === undefined || uint(r.reply_timestamp)) &&
                    uint(r.record) &&
                    (!r.record || (text.teamId > 0 && choice?.teamId === text.teamId && uint(nextId))) &&
                    (index === 0
                        ? r.text_id === row.firstId
                        : data.replies.get(previous.record)?.textId === r.text_id &&
                          r.timestamp >= previous.timestamp) &&
                    (index + 1 === entry.reply.length ? nextId === 0 : nextId === entry.reply[index + 1].text_id)
                )
            }) &&
            new Set(entry.reply.map((r) => r.text_id)).size === entry.reply.length &&
            entry.reward.every((id) => entry.reply.some((r) => r.text_id === id && data.texts.get(id)?.reward)) &&
            new Set(entry.reward).size === entry.reward.length,
        'Invalid saved Pami text, choice or attachment record',
        ErrorCode.GameConfig,
    )
    return now >= entry.timestamp + row.time && (!row.disappear || now < entry.timestamp + row.disappear)
}
// MergeData (0601c511) merges complete letters by mail_id. Send all letters
// at login, but only affected IDs on read, reply, reward and new delivery.
export function pamiMailSnapshot(tables, state, now, ids) {
    const data = catalog(tables),
        ledger = stateData(state)
    const buckets = new Map()
    const entries = ids ? Array.from(ids, (id) => ledger.letters[id]) : Object.values(ledger.letters)
    for (const e of entries) {
        const row = data.letters.get(e.mail_id)
        if (!row || (!visible(data, e, now) && now >= e.timestamp + row.time)) continue
        // UI categories determine access. The wire uses letter type and
        // configured sender, independent of ownership or saved instance GUID.
        if (!buckets.has(row.type)) buckets.set(row.type, [])
        buckets.get(row.type).push({
            mail_id: e.mail_id,
            hero_id: String(row.group.heroId),
            reply: e.reply.map((r) => ({ ...r })),
            latest_read: e.latest_read,
            timestamp: e.timestamp,
            reward: [...e.reward],
            args: e.args ?? [],
        })
    }
    return {
        mail_tab: [...buckets]
            .sort(([a], [b]) => a - b)
            .map(([mail_type, contents]) => ({
                mail_type,
                contents: contents.sort((a, b) => a.mail_id - b.mail_id),
            })),
    }
}
export function pamiLetter(tables, state, id, now) {
    const data = catalog(tables),
        row = data.letters.get(id),
        entry = stateData(state).letters[id]
    ensure(
        row && entry && unlocked(data, state, row) && visible(data, entry, now),
        'Pami letter is not delivered or available',
        ErrorCode.PamiLetterNotFound,
    )
    return { row, entry, data }
}
function publishLetters(c, push, delivered = new Set()) {
    const changed = preparePamiMail(c.tables, c.state, c.now, { delivered })
    if (delivered.size) push('CSProtoPamiMailSync', pamiMailSnapshot(c.tables, c.state, c.now, delivered))
    return changed
}
export function notifyPamiMail(c, name) {
    // 9971–9973 have already observed both the source and any successors.
    if (!/(?:Task|Hero|GMCommand|ActivityConditionOpen)/.test(name)) return
    publishLetters(c, c.pushBefore)
}
// Call only AFTER the system delivery plan projects the final public bitmap.
// Battle reports may borrow pamiMail from a pending/base state, so install a
// fresh ledger before any observer can change delivery records or signatures.
export function notifyPamiSystemUnlock(c, ids) {
    ensure(Array.isArray(ids), 'Pami system notification IDs are invalid', ErrorCode.GameConfig)
    const changedHero = takePamiHeroChange(c.state)
    if (!changedHero && !ids.length) return false
    if (!changedHero) {
        const systems = catalog(c.tables).systemIds
        if (!ids.some((id) => systems.includes(id))) return false
    }
    if (c.state.pamiMail !== undefined) c.state.pamiMail = structuredClone(c.state.pamiMail)
    return publishLetters(c, c.push)
}
function openLetter(c, id, delivered) {
    preparePamiMail(c.tables, c.state, c.now, { delivered })
    const letter = pamiLetter(c.tables, c.state, id, c.now)
    delivered.add(id)
    return letter
}
export function registerPamiMail(on) {
    on('PamiMailRead', (c, r) => {
        const delivered = new Set()
        const { data, entry } = openLetter(c, r.u32, delivered),
            readyAt = textAvailableAt(data, entry, entry.reply.at(-1))
        if (!entry.latest_read || (c.now >= readyAt && (entry.read_at ?? 0) < readyAt)) {
            entry.latest_read = true
            entry.read_at = c.now
            stateData(c.state).revision++
        }
        publishLetters(c, c.pushBefore, delivered)
        return {}
    })
    on('PamiMailChoose', (c, r) => {
        const affected = new Set()
        const data = catalog(c.tables),
            text = data.texts.get(r.text_id),
            choice = data.replies.get(r.reply_id)
        ensure(text, 'Pami source text configuration not found', ErrorCode.PamiLetterTextConfFail)
        const { row, entry } = openLetter(c, text.letterId, affected)
        const record = entry.reply.find((t) => t.text_id === text.id)
        ensure(record, 'Pami text is not delivered', ErrorCode.PamiLetterNotFound)
        ensure(c.now >= textAvailableAt(data, entry, record), 'Pami text has not arrived', ErrorCode.PamiLetterNotFound)
        ensure(
            choice && choice.teamId === text.teamId && text.teamId > 0,
            'Pami reply does not belong to this text',
            ErrorCode.PamiLetterReplyConfFail,
        )
        const next = choice.textId ? data.texts.get(choice.textId) : undefined
        ensure(
            uint(choice.textId) && (!choice.textId || next?.letterId === row.id),
            'Pami continuation text configuration is invalid',
            ErrorCode.PamiLetterTextConfFail,
        )
        ensure(
            !record.record || record.record === choice.id,
            'Pami reply choice is already committed',
            ErrorCode.InvalidArgument,
        )
        const isLatest = record === entry.reply.at(-1)
        let changed = false
        if (!record.record) {
            if (next) {
                ensure(
                    !entry.reply.some((r) => r.text_id === next.id),
                    'Pami continuation contains a cycle',
                    ErrorCode.PamiLetterTextConfFail,
                )
                const delivered = { text_id: next.id, record: 0, timestamp: c.now }
                // Native Populate inserts before equal timestamps, whereas a
                // due pending text is appended. Use the smallest uint-second
                // ordering step only for a same-second zero-delay successor;
                // keep the source and actual reply timestamps unchanged.
                if (textAvailableAt(data, entry, delivered) === textAvailableAt(data, entry, record))
                    delivered.timestamp++
                textAvailableAt(data, entry, delivered)
                entry.reply.push(delivered)
                entry.latest_read = false
            }
            record.record = choice.id
            record.reply_timestamp = c.now
            changed = true
        }
        // The callback reads the replied source. A newly delivered continuation
        // stays unread, and retrying an older choice cannot acknowledge it.
        if (isLatest && !next && !entry.latest_read) {
            entry.latest_read = true
            entry.read_at = c.now
            changed = true
        }
        if (changed) stateData(c.state).revision++
        // The current native callback sets the existing text's reply ID.
        // Publish the authoritative timestamps after that success callback.
        publishLetters(c, c.push, affected)
        return {}
    })
    on('PamiMailReward', (c, r) => {
        const delivered = new Set()
        const data = catalog(c.tables),
            text = data.texts.get(r.u32)
        ensure(text, 'Pami reward text configuration not found', ErrorCode.PamiLetterTextConfFail)
        const { entry } = openLetter(c, text.letterId, delivered),
            record = entry.reply.find((t) => t.text_id === text.id)
        ensure(
            record && c.now >= textAvailableAt(data, entry, record),
            'Pami reward text is not reached',
            ErrorCode.PamiLetterNotFound,
        )
        ensure(text.reward, 'Pami text has no attachment', ErrorCode.InvalidArgument)
        if (entry.reward.includes(text.id)) {
            publishLetters(c, c.push, delivered)
            return { rewards: [] }
        }
        const rewards = grantRewards(c.tables, c.state, parseRewards(text.reward))
        entry.reward.push(text.id)
        entry.reward_at = c.now
        stateData(c.state).revision++
        const source = rewardSource(c.tables, 'pamiMailReward')
        publishLetters(c, c.push, delivered)
        return { ...(source === undefined ? {} : { src: source }), rewards }
    })
}
