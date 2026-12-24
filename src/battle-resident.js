import { isDeepStrictEqual } from 'node:util'
import { readDraftField } from './dirty-rows.js'
import { petView } from './roster-draft.js'
import { worldView } from './world-object-draft.js'

// Derived combat data that outlives one report: actor sheets, enemy spawns and
// observers that last found nothing to do. It never holds account state. Each
// entry remembers every field it was computed from, and is reused only while
// the current draft still has those exact values.
//
// Entries are kept only when all inputs came from the published generation the
// report started from. A failed report therefore leaves nothing to undo.
const limit = 256
// Containers a report replaces although most of their fields stay the same.
// Look inside them; any other object is one input, compared by identity.
const containers = {
    player: { basic_info: {}, heros_info: {} },
    world: {},
    combat: { entities: {}, bullets: {}, summons: {} },
}
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function readRoot(state, key) {
    if (key === 'pets') return petView(state)
    if (key === 'worldObjects') return worldView(state)
    return readDraftField(state, key)
}

// Reading is recorded. Writing, listing or testing fields of a container is
// not a plain dependency, so such a computation is never kept.
function recorder(target, shape, read, run) {
    const node = { values: new Map(), children: new Map() },
        views = new Map()
    const refuse = () => {
        run.refused = true
        throw Error('Resident computation needs the editable state')
    }
    node.view = new Proxy(
        {},
        {
            get(_, key) {
                if (typeof key === 'symbol') return refuse()
                if (views.has(key)) return views.get(key)
                const value = read(target, key)
                if (Object.hasOwn(shape, key) && object(value)) {
                    const child = recorder(value, shape[key], readDraftField, run)
                    node.children.set(key, child)
                    views.set(key, child.view)
                    return child.view
                }
                node.values.set(key, value)
                return value
            },
            set: refuse,
            deleteProperty: refuse,
            defineProperty: refuse,
            has: refuse,
            ownKeys: refuse,
            getOwnPropertyDescriptor: refuse,
        },
    )
    return node
}
function matches(node, target, read) {
    const { values, children } = (node.inputs ??= {
        values: [...node.values].flat(),
        children: [...node.children].flat(),
    })
    for (let i = 0; i < values.length; i += 2) if (!Object.is(read(target, values[i]), values[i + 1])) return false
    for (let i = 0; i < children.length; i += 2) {
        const value = read(target, children[i])
        if (!object(value) || !matches(children[i + 1], value, readDraftField)) return false
    }
    return true
}

export class BattleResident {
    #entries = new Map()
    #base
    #owner
    // Enemy definitions validate their own inputs; see enemyDefinition().
    spawns = Object.assign(new Map(), { resident: true })
    enemies = new WeakMap()
    // Recompute and compare every reuse. Used by tests and replay checks.
    static verify = false

    begin(owner, base) {
        if (this.#owner !== owner) {
            this.#owner = owner
            this.#entries.clear()
            this.spawns.clear()
        }
        if (this.spawns.size > 2048) this.spawns.clear()
        this.#base = base
    }
    end() {
        this.#base = undefined
    }
    // `external` is the one input that lives outside the player state.
    derive(key, state, compute, external) {
        const entry = this.#entries.get(key)
        if (entry && entry.external === external && matches(entry.reads, state, readRoot)) {
            if (BattleResident.verify && !isDeepStrictEqual(compute(state), entry.value))
                throw Error(`Resident battle value is stale: ${key}`)
            return entry.value
        }
        if (!this.#base) return compute(state)
        const run = { refused: false },
            reads = recorder(state, containers, readRoot, run)
        let value
        try {
            value = compute(reads.view)
        } catch {
            // Repeat on the real state so errors and results stay ordinary.
            this.#entries.delete(key)
            return compute(state)
        }
        if (run.refused || !matches(reads, this.#base, readRoot)) {
            this.#entries.delete(key)
            return run.refused ? compute(state) : value
        }
        if (this.#entries.size >= limit) this.#entries.clear()
        this.#entries.set(key, { reads, value, external })
        return value
    }
    // Skip an observer while everything it read when it last did nothing is
    // unchanged. `observe` returns true when it had something to do.
    settled(key, state, observe) {
        const entry = this.#entries.get(key)
        if (entry && matches(entry.reads, state, readRoot)) {
            if (BattleResident.verify && observe(state)) throw Error(`Resident battle observer is stale: ${key}`)
            return true
        }
        this.#entries.delete(key)
        return false
    }
    // Call right after `observe` ran on the editable state and changed nothing.
    settle(key, state, observe) {
        const run = { refused: false },
            reads = recorder(state, containers, readRoot, run)
        try {
            if (!this.#base || observe(reads.view) || run.refused || !matches(reads, this.#base, readRoot)) return
        } catch {
            return
        }
        if (this.#entries.size >= limit) this.#entries.clear()
        this.#entries.set(key, { reads })
    }
}

export function battleDerived(c, key, compute, external) {
    return c.battleResident ? c.battleResident.derive(key, c.state, compute, external) : compute(c.state)
}
