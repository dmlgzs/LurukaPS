// Only ordinary battle forks use blocks. Reading the public field (including
// JSON.stringify and structuredClone) materializes the original ordered object.
const damage = journalField('breakDamageElements')
const receipts = journalField('serverBreakHurtReceipts')
const { active, attach } = damage
const immutable = new WeakSet()
const sealedBlocks = new WeakSet()

// Plain server-generated records have no nested state beyond their empty
// snapshot. Imported records and captured actor data stay on the copy path.
export function ownDamageRecord(row) {
    if (
        !Object.keys(row.snapshot).length &&
        Object.values(row).every((v) => v === row.snapshot || v === null || typeof v !== 'object')
    ) {
        Object.freeze(row.snapshot)
        immutable.add(Object.freeze(row))
    }
    return row
}
export function endDamageRecord(prior, time) {
    const row = { ...prior, ended_at: time }
    if (immutable.has(prior)) immutable.add(Object.freeze(row))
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
            const journal = journals.get(battle)
            return journal?.blocks && Object.getOwnPropertyDescriptor(battle, field)?.get === materialize
                ? journal
                : null
        },
        attach(copy, blocks, size) {
            journals.set(copy, { blocks, size, owned: new Set() })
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
export function combatHeader(base, skipReceipts = false) {
    const copy = Object.create(null)
    for (const key of Object.keys(base))
        copy[key] =
            key === 'breakDamageElements' || (skipReceipts && key === 'serverBreakHurtReceipts') ? undefined : base[key]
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
export function forkCombatJournal(base, retainOnly = false) {
    const previous = active(base)
    const priorReceipts = receipts.active(base)
    // A skill or bullet fork must not expand a 2048-entry history just to
    // carry it forward. A flat legacy journal remains flat until a hit.
    if (retainOnly && !previous && !priorReceipts) return { ...base }
    const copy = previous || priorReceipts ? combatHeader(base, !!priorReceipts) : { ...base }
    if (priorReceipts && !previous && Object.hasOwn(base, 'breakDamageElements'))
        copy.breakDamageElements = base.breakDamageElements
    if (priorReceipts || (!retainOnly && copy.serverBreakHurtReceipts))
        forkBlocks(receipts, priorReceipts, copy, copy.serverBreakHurtReceipts)
    if (previous || (!retainOnly && copy.breakDamageElements))
        forkBlocks(damage, previous, copy, copy.breakDamageElements)
    return copy
}
function forkBlocks(field, previous, copy, map) {
    if (previous) {
        previous.owned.clear()
        return field.attach(copy, previous.blocks.slice(), previous.size)
    }
    if (Object.getPrototypeOf(map) !== Object.prototype || Object.getOwnPropertySymbols(map).length) return
    const keys = Object.keys(map)
    const size = keys.length
    // Legacy/mixed integer keys require the original Object.keys eviction order.
    if (size < blockSize || size > limit) return
    if (field === damage ? !keys.every(nativeKey) : !keys.every((key) => key.startsWith('[') && map[key] === true))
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
    field.attach(copy, blocks, size)
}

function locate(blocks, id) {
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].has(id)) return i
    return -1
}

export function damageRecord(battle, id) {
    const journal = active(battle)
    if (!journal) return battle.breakDamageElements?.[id]
    const key = String(id)
    return journal.blocks[locate(journal.blocks, key)]?.get(key)
}

export function writeDamageRecord(battle, id, row) {
    const journal = active(battle)
    if (!journal || !nativeKey(id)) return false
    return writeRecord(journal, id, row, locate(journal.blocks, id))
}
// Only native JSON tuple receipts enter this path. A mixed legacy map
// retains its original ordering and bounded writer.
export function recordBreakReceipt(battle, key) {
    const journal = receipts.active(battle)
    if (!journal) return null
    if (locate(journal.blocks, key) >= 0) return false
    return writeRecord(journal, key, true, -1)
}
// Only native, true-valued receipts can use this transient SQL projection.
// Do not expose mutable blocks to a writer or expand the live journal.
export class BreakReceiptSnapshot {
    static from(battle) {
        const journal = receipts.active(battle)
        return journal ? new BreakReceiptSnapshot(journal) : battle.serverBreakHurtReceipts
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
function writeRecord(journal, id, row, existing) {
    const { blocks, owned } = journal
    function writable(i) {
        if (!owned.has(blocks[i])) {
            const prior = blocks[i]
            blocks[i] = new Map(prior)
            if (sealedBlocks.has(prior)) sealedBlocks.add(blocks[i])
            owned.add(blocks[i])
        }
        return blocks[i]
    }
    if (existing < 0) {
        if (journal.size === limit) {
            const first = writable(0)
            first.delete(first.keys().next().value)
            if (!first.size) owned.delete(blocks.shift())
        } else journal.size++
        if (blocks.at(-1).size === blockSize) {
            const tail = new Map()
            sealedBlocks.add(tail)
            blocks.push(tail)
            owned.add(tail)
        }
    }
    const block = writable(existing >= 0 ? existing : blocks.length - 1)
    if (!immutable.has(row)) sealedBlocks.delete(block)
    block.set(id, row)
    return true
}
