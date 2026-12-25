// Only ordinary battle forks use blocks. Reading the public field (including
// JSON.stringify and structuredClone) materializes the original ordered object.
const damage = journalField('breakDamageElements')
const receipts = journalField('serverBreakHurtReceipts')
const effects = journalField('elements')
const { active, attach } = damage
// Every added and freed effect gets this mark. A private field sits on the
// object itself: no global table to grow, and copies never inherit it.
class Marked extends function (row) {
    return row
} {
    #immutable = true
    static has(row) {
        return row !== null && typeof row === 'object' && #immutable in row
    }
}
const immutable = {
    add: (row) => Object.freeze(new Marked(row)),
    has: Marked.has,
}
const sealedBlocks = new WeakSet()

// Plain server-generated records have no nested state beyond their empty
// snapshot. Imported records and captured actor data stay on the copy path.
export function ownDamageRecord(row) {
    const { snapshot } = row
    if (Object.keys(snapshot).length) return row
    for (const key in row) {
        const value = row[key]
        if (value !== snapshot && value !== null && typeof value === 'object') return row
    }
    Object.freeze(snapshot)
    return immutable.has(row) ? row : immutable.add(row)
}
export function endDamageRecord(prior, time) {
    const row = { ...prior, ended_at: time }
    if (immutable.has(prior)) immutable.add(row)
    return row
}
export function reusableDamageRecord(row) {
    return immutable.has(row)
}

// No reference to a request draft crosses the flush boundary. Unsealed
// blocks containing imported or mutable records are detached individually.
export function sealDamageJournal(battle) {
    const source = active(battle)
    if (!source) return
    const blocks = source.blocks.map((block) => (sealedBlocks.has(block) ? block : structuredClone(block)))
    source.owned.clear()
    const saved = {}
    return attach(saved, blocks, source.size)
}

export function restoreDamageJournal(battle, saved, borrow, copy) {
    const source = active(saved)
    if (!source) return false
    if (borrow) attach(battle, source.blocks.slice(), source.size)
    else {
        const map = Object.create(null)
        for (const block of source.blocks) for (const [id, row] of block) map[id] = row
        battle.breakDamageElements = copy(map)
    }
    return true
}
const blockSize = 64
const limit = 2048
const nativeKey = (id) => /^[1-9]\d{9,19}$/.test(id) && (id.length > 10 || id >= '4294967295')

const getterOf = Object.prototype.__lookupGetter__
function journalField(field) {
    const journals = new WeakMap()
    function materialize() {
        const journal = journals.get(this)
        if (journal.flat) return journal.flat
        const map = Object.create(null)
        const put = (row, id) => {
            map[id] = row
        }
        for (const block of journal.blocks) block.forEach(put)
        journal.flat = Object.setPrototypeOf(map, Object.prototype)
        journal.blocks = null
        journal.owned.clear()
        return journal.flat
    }
    function replace(value) {
        Object.defineProperty(this, field, { value, writable: true, configurable: true, enumerable: true })
        journals.delete(this)
    }
    return {
        active(battle) {
            // Asked for every row of a report: unlike a property descriptor,
            // this lookup leaves nothing behind for the collector.
            const journal = journals.get(battle)
            return journal?.blocks && getterOf.call(battle, field) === materialize ? journal : null
        },
        attach(copy, blocks, size, top) {
            journals.set(copy, { blocks, size, top, owned: new Set() })
            return Object.defineProperty(copy, field, {
                get: materialize,
                set: replace,
                enumerable: true,
                configurable: true,
            })
        },
    }
}
// Count without opening the lazy 2048-entry getter.
export function journalCount(saved) {
    return active(saved)?.size ?? Object.keys(saved).length
}

// Preserve property order without opening the 2048-entry history getter.
export function combatHeader(base, skipReceipts = false, skipEffects = false) {
    const copy = Object.create(null)
    for (const key of Object.keys(base))
        copy[key] =
            key === 'breakDamageElements' ||
            (skipReceipts && key === 'serverBreakHurtReceipts') ||
            (skipEffects && key === 'elements')
                ? undefined
                : base[key]
    return Object.setPrototypeOf(copy, Object.prototype)
}
export function carryDamageJournal(base, draft) {
    const source = active(base)
    if (!source) {
        draft.breakDamageElements = base.breakDamageElements
        return
    }
    source.owned.clear()
    attach(draft, source.blocks.slice(), source.size)
}
// Lend an untouched effect or receipt history to a private image of the same
// battle. Reading it instead would flatten the original, and the next report
// would have to split it into blocks again.
export function carryHistory(base, draft, name) {
    const field = name === 'elements' ? effects : name === 'serverBreakHurtReceipts' ? receipts : null
    const source = field?.active(base)
    if (!source) return false
    source.owned.clear()
    field.attach(draft, source.blocks.slice(), source.size, source.top)
    return true
}
// Whether a history field of two images of a battle still has the same blocks.
export function sameHistory(base, draft, name) {
    const field =
        name === 'elements'
            ? effects
            : name === 'serverBreakHurtReceipts'
              ? receipts
              : name === 'breakDamageElements'
                ? damage
                : null
    const a = field?.active(base),
        b = a && field.active(draft)
    return (
        !!b &&
        a.size === b.size &&
        a.top === b.top &&
        a.blocks.length === b.blocks.length &&
        a.blocks.every((block, i) => block === b.blocks[i])
    )
}
export function sharesDamageJournal(base, draft) {
    const a = active(base)
    if (!a) return false
    const b = active(draft)
    return (
        !!b &&
        a.size === b.size &&
        a.blocks.length === b.blocks.length &&
        a.blocks.every((block, i) => block === b.blocks[i])
    )
}
export function forkCombatJournal(base, retainOnly = false, splitEffects = false) {
    const previous = active(base)
    const priorReceipts = receipts.active(base)
    const priorEffects = effects.active(base)
    // A skill or bullet fork must not expand a 2048-entry history just to
    // carry it forward. A flat legacy journal remains flat until a hit.
    if (retainOnly && !previous && !priorReceipts && !priorEffects) return { ...base }
    const copy =
        previous || priorReceipts || priorEffects ? combatHeader(base, !!priorReceipts, !!priorEffects) : { ...base }
    if ((priorReceipts || priorEffects) && !previous && Object.hasOwn(base, 'breakDamageElements'))
        copy.breakDamageElements = base.breakDamageElements
    // Repack sparse blocks on the next fork after many out-of-order frees.
    // The public getter and SQL projection always see the original plain object.
    if (priorEffects && priorEffects.blocks.length <= (2 * limit) / blockSize) forkBlocks(effects, priorEffects, copy)
    else if (splitEffects || priorEffects) {
        const map = base.elements ?? {}
        if (!forkBlocks(effects, null, copy, map)) copy.elements = { ...map }
    }
    if (priorReceipts || (!retainOnly && copy.serverBreakHurtReceipts))
        forkBlocks(receipts, priorReceipts, copy, copy.serverBreakHurtReceipts)
    if (previous || (!retainOnly && copy.breakDamageElements))
        forkBlocks(damage, previous, copy, copy.breakDamageElements)
    return copy
}
function forkBlocks(field, previous, copy, map) {
    if (previous) {
        previous.owned.clear()
        return field.attach(copy, previous.blocks.slice(), previous.size, previous.top)
    }
    if (Object.getPrototypeOf(map) !== Object.prototype || Object.getOwnPropertySymbols(map).length) return
    const keys = Object.keys(map)
    const size = keys.length
    // Legacy/mixed integer keys require the original Object.keys eviction order.
    if (size < blockSize || size > limit) return
    if (field === receipts ? !keys.every((key) => key.startsWith('[') && map[key] === true) : !keys.every(nativeKey))
        return
    const blocks = []
    for (let start = 0; start < size; start += blockSize) {
        const block = new Map()
        let safe = field === damage
        for (let i = start; i < Math.min(start + blockSize, size); i++) {
            const row = map[keys[i]]
            block.set(keys[i], row)
            safe = safe && immutable.has(row)
        }
        if (safe) sealedBlocks.add(block)
        blocks.push(block)
    }
    return field.attach(copy, blocks, size)
}

// Clients issue increasing identifiers, so most lookups are for a new row.
// `top` is never below any stored key; a larger key cannot be present.
const above = (a, b) => (a.length === b.length ? a > b : a.length > b.length)
function locate(journal, id) {
    const { blocks } = journal
    if (journal.top === undefined) {
        let top = ''
        for (const block of blocks) for (const key of block.keys()) if (above(key, top)) top = key
        journal.top = top
    }
    if (above(id, journal.top)) return -1
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].has(id)) return i
    return -1
}

// Effects can be replaced by encounter logic or materialized by a legacy
// reader mid-report. Never retain a block cursor across those operations.
export function effectRecord(battle, id) {
    const journal = effects.active(battle)
    return journal ? journal.blocks[locate(journal, id)]?.get(id) : battle.elements[id]
}
export function writeEffect(battle, id, row, cursor) {
    const journal = effects.active(battle)
    if (!journal || !nativeKey(id)) {
        const map = battle.elements
        if (row === undefined) {
            if (cursor.map === map && Object.hasOwn(map, id)) cursor.count--
            delete map[id]
        } else {
            if (cursor.map !== map) {
                cursor.map = map
                cursor.count = Object.keys(map).length
            }
            if (!Object.hasOwn(map, id)) {
                if (cursor.count >= limit) delete map[Object.keys(map)[0]]
                else cursor.count++
            }
            map[id] = row
        }
        return
    }
    const i = locate(journal, id)
    if (row !== undefined) {
        writeRecord(journal, id, row, i)
        return
    }
    if (i >= 0) {
        const block = writable(journal, i)
        block.delete(id)
        journal.size--
        if (!block.size) {
            journal.blocks.splice(i, 1)
            journal.owned.delete(block)
        }
    }
}
// Presence readers need no flattened compatibility dictionary or report-local
// Break proof. Raw Combine inputs remain available to the caller's predicate.
export function findEffect(battle, predicate) {
    const journal = effects.active(battle)
    if (journal) {
        for (const block of journal.blocks) for (const value of block.values()) if (predicate(value)) return value
    } else {
        const rows = battle?.elements ?? {}
        for (const key in rows) if (Object.hasOwn(rows, key) && predicate(rows[key])) return rows[key]
    }
}
// The same dictionary its getter returns, for a save that must not flatten the
// live journal: the next report would have to split it into blocks again.
const journalEffects = new WeakSet()
// Blocks of a lent history are copied before a write, so the same blocks still
// describe the same records and their dictionary can be handed out again.
const savedBlocks = new WeakMap()
function savedOnce(journal, lent, build) {
    const last = lent && journal.blocks.at(-1)
    if (!last) return build()
    const known = savedBlocks.get(last)
    if (known?.blocks.length === journal.blocks.length && known.blocks.every((block, i) => block === journal.blocks[i]))
        return known.value
    const value = build()
    savedBlocks.set(last, { blocks: journal.blocks.slice(), value })
    return value
}
// Only records a report journal holds are known to be replaced, never edited.
export const heldEffects = (map) => journalEffects.has(map)
export function savedEffects(battle, lent = false) {
    const journal = effects.active(battle)
    if (!journal) return battle.elements
    return savedOnce(journal, lent, () => {
        const map = Object.create(null)
        const put = (row, id) => {
            map[id] = row
        }
        for (const block of journal.blocks) block.forEach(put)
        journalEffects.add(map)
        return Object.setPrototypeOf(map, Object.prototype)
    })
}
export function effectValues(battle, context) {
    const journal = effects.active(battle)
    const token = journal ?? battle.elements
    if (token && context.unrestrictedElements === token) return null
    if (!journal) return { token, rows: Object.values(token) }
    const rows = []
    for (const block of journal.blocks) for (const value of block.values()) rows.push(value)
    return { token, rows }
}

export function damageRecord(battle, id) {
    const journal = active(battle)
    if (!journal) return battle.breakDamageElements?.[id]
    const key = String(id)
    return journal.blocks[locate(journal, key)]?.get(key)
}

export function writeDamageRecord(battle, id, row) {
    const journal = active(battle)
    if (!journal || !nativeKey(id)) return false
    return writeRecord(journal, id, row, locate(journal, id))
}
// Only native JSON tuple receipts enter this path. A mixed legacy map
// retains its original ordering and bounded writer.
export function recordBreakReceipt(battle, key) {
    const journal = receipts.active(battle)
    if (!journal) return null
    if (locate(journal, key) >= 0) return false
    return writeRecord(journal, key, true, -1)
}
// Only native, true-valued receipts can use this transient SQL projection.
// Do not expose mutable blocks to a writer or expand the live journal.
export class BreakReceiptSnapshot {
    static from(battle, lent = false) {
        const journal = receipts.active(battle)
        if (!journal) return battle.serverBreakHurtReceipts
        return savedOnce(journal, lent, () => new BreakReceiptSnapshot(journal))
    }
    constructor(journal) {
        this.keys = new Array(journal.size)
        let i = 0
        const append = (_, key) => {
            this.keys[i++] = key
        }
        for (const block of journal.blocks) block.forEach(append)
    }
}
function writable({ blocks, owned }, i) {
    if (!owned.has(blocks[i])) {
        const prior = blocks[i]
        blocks[i] = new Map(prior)
        if (sealedBlocks.has(prior)) sealedBlocks.add(blocks[i])
        owned.add(blocks[i])
    }
    return blocks[i]
}
function writeRecord(journal, id, row, existing) {
    const { blocks, owned } = journal
    if (existing < 0) {
        if (journal.size === limit) {
            const first = writable(journal, 0)
            first.delete(first.keys().next().value)
            if (!first.size) owned.delete(blocks.shift())
        } else journal.size++
        if (!blocks.length || blocks.at(-1).size === blockSize) {
            const tail = new Map()
            sealedBlocks.add(tail)
            blocks.push(tail)
            owned.add(tail)
        }
    }
    const block = writable(journal, existing >= 0 ? existing : blocks.length - 1)
    if (!immutable.has(row)) sealedBlocks.delete(block)
    block.set(id, row)
    if (journal.top !== undefined && above(id, journal.top)) journal.top = id
    return true
}
