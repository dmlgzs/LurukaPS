import { observedReads, readDraftBranch, readDraftField, registerDraftView } from './dirty-rows.js'

// Most ordinary requests change nothing that tasks, the journey, the battle
// pass and the like depend on, yet each of them was checked every time. A
// check that found nothing to do is remembered with every field it read, and
// repeated only once one of those fields, or the time it depends on, differs.
//
// The fields are recorded while the check runs, not listed by hand. A first
// attempt gets a view that can only be read; as soon as the check wants to
// change or send something it is run again on the real state.
const watches = new WeakMap()
// Tests and replays repeat every skipped check and require that it had nothing to do.
export const requestChecks = { verify: false }
// Look inside these; any other object is one input, compared by identity.
const branches = {
    player: { basic_info: {}, heros_info: {} },
    world: {},
    home: {},
    combat: {},
    journey: {},
    achievements: {},
    gacha: {},
    worldObjectAoi: {},
}
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Thrown and caught here for every attempt that turns out to need an edit.
const needsEdit = Error('This check needs the editable state')

function record(target, shape, run) {
    const values = new Map(),
        children = new Map(),
        // Fields asked for by name only.
        present = new Map()
    const refuse = () => {
        run.refused = true
        throw needsEdit
    }
    function field(key, editable) {
        if (typeof key === 'symbol') return refuse()
        const child = children.get(key)
        if (child) return editable ? child.view : child.lent
        if (!values.has(key)) {
            const branch = Object.hasOwn(shape, key) && readDraftBranch(target, key)
            if (object(branch)) {
                children.set(key, record(branch, shape[key], run))
                return field(key, editable)
            }
            values.set(key, readDraftField(target, key))
        }
        const value = values.get(key)
        return editable && value !== null && typeof value === 'object' ? refuse() : value
    }
    const face = (editable) =>
        new Proxy(
            {},
            {
                get: (_, key) => field(key, editable),
                // Object.hasOwn() needs no more than this.
                getOwnPropertyDescriptor(_, key) {
                    if (typeof key === 'symbol') return refuse()
                    if (!present.has(key)) present.set(key, Object.hasOwn(target, key))
                    return present.get(key) ? { get: refuse, enumerable: true, configurable: true } : undefined
                },
                set: refuse,
                deleteProperty: refuse,
                defineProperty: refuse,
                has: refuse,
                ownKeys: refuse,
            },
        )
    // An object read from `view` may be written to next, so it is refused. What
    // readDraftField() and its kind return is only read, however deep.
    const view = face(true),
        lent = face(false)
    for (const state of [view, lent]) {
        registerDraftView(
            state,
            (key) => field(key, false),
            (key) => field(key, true),
        )
        observedReads.set(state, (key) => field(key, false))
    }
    return { view, lent, values, children, present }
}
function matches(node, target) {
    const { values, children, present } = (node.inputs ??= {
        values: [...node.values].flat(),
        children: [...node.children].flat(),
        present: [...node.present].flat(),
    })
    for (let i = 0; i < values.length; i += 2)
        if (!Object.is(readDraftField(target, values[i]), values[i + 1])) return false
    for (let i = 0; i < children.length; i += 2) {
        const value = readDraftBranch(target, children[i])
        if (!object(value) || !matches(children[i + 1], value)) return false
    }
    for (let i = 0; i < present.length; i += 2) if (Object.hasOwn(target, present[i]) !== present[i + 1]) return false
    return true
}

class RequestWatch {
    #entries = new Map()
    #base
    begin(base) {
        this.#base = base
        return this
    }
    // `clock` names the period `c.now` falls into. A check that reads the time
    // without one is never remembered.
    check(key, c, observe, clock) {
        const entry = this.#entries.get(key)
        if (entry && (entry.now === c.now || entry.period === clock?.(c.now)) && matches(entry.reads, c.state)) {
            if (requestChecks.verify && !this.#attempt(c, observe, clock).done)
                throw Error(`Skipped check had work: ${key}`)
            entry.now = c.now
            return entry.value
        }
        const { done, value, reads } = this.#attempt(c, observe, clock)
        // Values from the unfinished request may still change in place.
        if (done && matches(reads, this.#base))
            this.#entries.set(key, { reads, value, now: c.now, period: clock ? clock(c.now) : undefined })
        else this.#entries.delete(key)
        return done ? value : observe(c)
    }
    #attempt(c, observe, clock) {
        const run = { refused: false },
            reads = record(c.state, branches, run)
        const context = new Proxy(
            {},
            {
                get(_, key) {
                    if (key === 'state') return reads.view
                    if (key === 'now' && clock) return c.now
                    if (key === 'id' || key === 'tables' || key === 'activityCatalog') return c[key]
                    if (key !== 'now' && c[key] === undefined) return
                    run.refused = true
                    throw Error('This check needs the real request')
                },
                set() {
                    run.refused = true
                    return false
                },
            },
        )
        try {
            const value = observe(context)
            return { done: !run.refused, value, reads }
        } catch {
            // Repeated on the real state, so errors stay what they were.
            return { done: false }
        }
    }
}

// `base` is the published state the request started from.
export function requestWatch(game, session, base) {
    let watch = watches.get(session)
    if (!watch || watch.owner !== session.id || watch.token !== session.token || watch.tables !== game.tables) {
        watch = { owner: session.id, token: session.token, tables: game.tables, checks: new RequestWatch() }
        watches.set(session, watch)
    }
    return watch.checks.begin(base)
}
