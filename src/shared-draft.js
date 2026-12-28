const object = (value) => value !== null && typeof value === 'object'

// Plain assignment keeps the copy in the engine's fast object layout, which
// every later fork of this state inherits. Only on-demand fields need more.
function shallow(source) {
    const copy = Object.create(Object.getPrototypeOf(source))
    for (const key of Reflect.ownKeys(source)) {
        const field = Object.getOwnPropertyDescriptor(source, key)
        if (!field.get && key !== '__proto__') copy[key] = field.value
        else Object.defineProperty(copy, key, { ...field, configurable: true })
    }
    return copy
}
// Copies known to hold no on-demand field can be spread, which is far cheaper.
const loaded = new WeakSet()
export function copyFields(source) {
    if (loaded.has(source)) {
        const copy = { ...source }
        loaded.add(copy)
        return copy
    }
    const copy = Object.create(Object.getPrototypeOf(source))
    let plain = Object.getPrototypeOf(source) === Object.prototype
    for (const key of Reflect.ownKeys(source)) {
        const field = Object.getOwnPropertyDescriptor(source, key)
        if (!field.get && key !== '__proto__') copy[key] = field.value
        else {
            Object.defineProperty(copy, key, { ...field, configurable: true })
            plain = false
        }
        if (typeof key !== 'string') plain = false
    }
    if (plain) loaded.add(copy)
    return copy
}
// Replace nested values with equal, already published ones. The source and
// every container it shares stay untouched; only containers on a changed path
// are copied. Fields that still load on demand are left alone.
export class SharedDraft {
    #owned = new Set()
    constructor(source) {
        this.source = source
        this.state = source
    }
    // The value at a path, unless it is missing or still loads on demand.
    peek(path) {
        let value = this.state
        for (const key of path) {
            if (!object(value)) return
            value = Object.getOwnPropertyDescriptor(value, key)?.value
        }
        return value
    }
    share(path, value, sealParent = false) {
        let target = this.state
        for (const key of path.slice(0, -1)) {
            const field = Object.getOwnPropertyDescriptor(target, key)
            if (!field || field.get || !object(field.value) || Array.isArray(field.value)) return
            target = field.value
        }
        const leaf = path.at(-1),
            field = Object.getOwnPropertyDescriptor(target, leaf)
        if (!field || field.get || field.value === undefined || field.value === null) return
        if (Array.isArray(field.value) !== Array.isArray(value)) return
        const same = field.value === value
        if (same && (!sealParent || Object.isFrozen(target))) return
        const parent = this.container(path.slice(0, -1))
        parent[leaf] = value
        if (sealParent) Object.freeze(parent)
    }
    container(path) {
        if (this.state === this.source) {
            this.state = shallow(this.source)
            this.#owned.add(this.state)
        }
        let target = this.state
        for (const key of path) {
            let child = target[key]
            if (!this.#owned.has(child) || Object.isFrozen(child)) {
                child = shallow(child)
                this.#owned.add(child)
                target[key] = child
            }
            target = child
        }
        return target
    }
}
