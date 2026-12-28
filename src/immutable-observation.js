// A pure observation may reuse its result only while every input is immutable.
// Prove an entire graph before marking any of its members (including cycles).
// Mutable/legacy inputs retain the original computation on every call.
// Each owner identifies one observation. Time-based readers must supply their
// accepted clock/deadline as an input; existing deadline scheduling is separate.
const immutable = new WeakSet()
const reusable = () => true
function stableInputs(inputs) {
    const seen = new Set()
    function stable(value) {
        if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return true
        if (typeof value === 'function') return false
        if (immutable.has(value) || seen.has(value)) return true
        if (
            !Object.isFrozen(value) ||
            ![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value))
        )
            return false
        seen.add(value)
        const descriptors = Object.getOwnPropertyDescriptors(value)
        for (const key of Reflect.ownKeys(descriptors)) {
            const descriptor = descriptors[key]
            if (!Object.hasOwn(descriptor, 'value') || !stable(descriptor.value)) return false
        }
        return true
    }
    if (!inputs.every(stable)) return false
    for (const value of seen) immutable.add(value)
    return true
}

export function immutableObservation() {
    const entries = new WeakMap()
    return (owner, inputs, observe, cacheable = reusable) => {
        if (!owner || typeof owner !== 'object') return observe()
        const previous = entries.get(owner)
        if (
            previous &&
            previous.inputs.length === inputs.length &&
            inputs.every((v, i) => Object.is(v, previous.inputs[i]))
        )
            return previous.value
        const value = observe()
        if (cacheable(value) && stableInputs(inputs)) entries.set(owner, { inputs: inputs.slice(), value })
        else entries.delete(owner)
        return value
    }
}
