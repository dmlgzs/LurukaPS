import protobuf from 'protobufjs'

// protobufjs checks, converts, verifies and then writes a message in four
// walks. Nearly every outgoing value is already in its canonical form, so one
// walk can write the same bytes. Anything else - an unknown field, a value that
// would need conversion, a missing required field - raises `bail`, and the
// caller repeats the message through protobufjs with its original errors.
const bail = Error('Not a canonical protocol message')
const maxDepth = 60
const maxUint64 = 0xffffffffffffffffn,
    maxInt64 = 0x7fffffffffffffffn
let bytes = Buffer.allocUnsafeSlow(64 * 1024),
    at = 0,
    busy = false

function reserve(size) {
    if (at + size <= bytes.length) return
    const next = Buffer.allocUnsafeSlow(Math.max(bytes.length * 2, at + size))
    bytes.copy(next, 0, 0, at)
    bytes = next
}
// Callers reserve room for a tag and a varint before writing either.
function varint(value) {
    while (value > 127) {
        bytes[at++] = (value & 127) | 128
        value >>>= 7
    }
    bytes[at++] = value
}
function varint64(low, high) {
    while (high) {
        bytes[at++] = (low & 127) | 128
        low = ((low >>> 7) | (high << 25)) >>> 0
        high >>>= 7
    }
    varint(low)
}
const unsignedText = /^(?:0|[1-9]\d{0,19})$/,
    signedText = /^(?:0|-?[1-9]\d{0,18})$/
const uint32 = (value) => {
    // Expanded report dictionaries carry small identifiers as decimal text.
    if (typeof value === 'string' && value.length < 11 && unsignedText.test(value)) value = Number(value)
    if (value >>> 0 !== value) throw bail
    varint(value)
}
const int32 = (value) => {
    if ((value | 0) !== value) throw bail
    if (value < 0) varint64(value >>> 0, 0xffffffff)
    else varint(value)
}
const sint32 = (value) => {
    if ((value | 0) !== value) throw bail
    varint(((value << 1) ^ (value >> 31)) >>> 0)
}
const fixed32 = (value) => {
    if (value >>> 0 !== value) throw bail
    at = bytes.writeUInt32LE(value, at)
}
const bool = (value) => {
    if (typeof value !== 'boolean') throw bail
    bytes[at++] = value ? 1 : 0
}
const float = (value) => {
    if (typeof value !== 'number' || value !== value) throw bail
    at = bytes.writeFloatLE(value, at)
}
const double = (value) => {
    if (typeof value !== 'number' || value !== value) throw bail
    at = bytes.writeDoubleLE(value, at)
}
const uint64 = (value) => {
    if (typeof value === 'string') {
        if (!unsignedText.test(value)) throw bail
        if (value.length > 15) {
            const id = BigInt(value)
            if (id > maxUint64) throw bail
            return varint64(Number(id & 0xffffffffn), Number(id >> 32n))
        }
        value = Number(value)
    } else if (!Number.isSafeInteger(value) || value < 0) throw bail
    varint64(value >>> 0, Math.floor(value / 4294967296))
}
// Returns a safe number, or a BigInt outside that range.
function signed(value) {
    if (typeof value !== 'string') {
        if (!Number.isSafeInteger(value)) throw bail
        return value
    }
    if (!signedText.test(value)) throw bail
    if (value.length <= 15) return Number(value)
    const id = BigInt(value)
    if (id > maxInt64 || id < -maxInt64 - 1n) throw bail
    return id
}
const int64 = (value) => {
    value = signed(value)
    if (typeof value === 'number') varint64(value >>> 0, Math.floor(value / 4294967296) >>> 0)
    else {
        const id = BigInt.asUintN(64, value)
        varint64(Number(id & 0xffffffffn), Number(id >> 32n))
    }
}
const sint64 = (value) => {
    value = signed(value)
    if (typeof value === 'number' && value > -0x8000000000000 && value < 0x8000000000000) {
        const zigzag = value < 0 ? -value * 2 - 1 : value * 2
        varint64(zigzag >>> 0, Math.floor(zigzag / 4294967296))
    } else {
        const id = BigInt(value),
            zigzag = BigInt.asUintN(64, (id << 1n) ^ (id >> 63n))
        varint64(Number(zigzag & 0xffffffffn), Number(zigzag >> 32n))
    }
}
const string = (value) => {
    // protobufjs has its own bytes for unpaired surrogates.
    if (typeof value !== 'string' || !value.isWellFormed()) throw bail
    const size = Buffer.byteLength(value)
    reserve(size + 10)
    varint(size)
    if (size) at += bytes.write(value, at, size, 'utf8')
}
const base64 = /^[A-Za-z0-9+/]*={0,2}$/
const blob = (value) => {
    if (typeof value === 'string') {
        if (value.length % 4 || !base64.test(value)) throw bail
        value = Buffer.from(value, 'base64')
    } else if (!(value instanceof Uint8Array)) throw bail
    reserve(value.length + 10)
    varint(value.length)
    bytes.set(value, at)
    at += value.length
}
const scalars = { uint32, int32, sint32, fixed32, bool, float, double, uint64, int64, sint64, string, bytes: blob }
const wires = { fixed32: 5, float: 5, double: 1, string: 2, bytes: 2 }

// Writes a nested message behind its own length. One byte is enough for most;
// longer bodies move up to make room.
function nested(write, value, depth) {
    const start = at++
    write(value, depth)
    const size = at - start - 1
    if (size < 128) {
        bytes[start] = size
        return
    }
    const extra = size < 16384 ? 1 : size < 2097152 ? 2 : size < 268435456 ? 3 : 4
    reserve(extra)
    bytes.copyWithin(start + 1 + extra, start + 1, at)
    at = start
    varint(size)
    at += size
}
// A nested message that is written exactly as it was before.
export class EncodedMessage {
    constructor(type, bytes) {
        this.type = type
        this.bytes = bytes
    }
}
// Fewer fields were read than the value owns. That is an error only if one of
// them is unknown: protobufjs also ignores a known field holding undefined.
function checkNames(type, value) {
    for (const key of Object.keys(value)) if (!type.fields[key]) throw bail
}

export class DirectEncoder {
    #writers = new Map()
    #misses = new Map()
    constructor(custom = new Set()) {
        this.custom = custom
    }
    // The message bytes, or null when protobufjs has to handle the value.
    encode(type, value) {
        const misses = this.#misses.get(type) ?? 0
        if (busy || misses > 64) return null
        const write = this.#writer(type)
        busy = true
        at = 0
        try {
            write(value, 0)
            if (misses) this.#misses.set(type, misses - 1)
            return Buffer.from(bytes.subarray(0, at))
        } catch (error) {
            // Not only `bail`: a throwing getter must surface from the original path.
            this.#misses.set(type, misses + 2)
            return null
        } finally {
            busy = false
            if (bytes.length > 4 * 1024 * 1024) bytes = Buffer.allocUnsafeSlow(64 * 1024)
        }
    }
    #writer(type) {
        let write = this.#writers.get(type)
        if (!write) {
            // Recursive types resolve through this slot until they are compiled.
            this.#writers.set(type, (value, depth) => this.#writers.get(type)(value, depth))
            this.#writers.set(type, (write = this.#compile(type)))
        }
        return write
    }
    #compile(type) {
        const refuse = () => {
            throw bail
        }
        if (this.custom.has(type) || protobuf.wrappers[type.fullName]) return refuse
        const names = ['type', 'bail', 'plain', 'reserve', 'varint', 'nested', 'checkNames'],
            values = [type, bail, Object.prototype, reserve, varint, nested, checkNames],
            body = []
        for (const [i, field] of type.fieldsArray
            .slice()
            .sort((a, b) => a.id - b.id)
            .entries()) {
            field.resolve()
            const name = JSON.stringify(field.name),
                isEnum = field.resolvedType instanceof protobuf.Enum,
                isMessage = field.resolvedType instanceof protobuf.Type,
                put = isMessage ? null : scalars[isEnum ? 'int32' : field.type]
            body.push(`v = m[${name}]`, 'if (v !== undefined) {', '++n')
            if (field.map || field.delimited || (field.repeated && field.packed) || (!isMessage && !put)) {
                body.push('throw bail', '}')
                continue
            }
            names.push('f' + i)
            values.push(isMessage ? this.#child(field.resolvedType) : put)
            const tag = ((field.id << 3) | (isMessage ? 2 : (wires[field.type] ?? 0))) >>> 0
            let one = `reserve(20); varint(${tag}); `
            if (isMessage) one += `nested(f${i}, x, d + 1)`
            else if (isEnum) {
                names.push('e' + i)
                values.push(new Set(Object.values(field.resolvedType.values)))
                one = `if (!e${i}.has(x)) throw bail; ${one}f${i}(x)`
            } else one += `f${i}(x)`
            if (field.repeated)
                body.push(
                    'if (v) {',
                    'if (!Array.isArray(v)) throw bail',
                    `for (let i = 0; i < v.length; ++i) { const x = v[i]; ${one} }`,
                    '}',
                )
            else body.push(`if (v !== null) { const x = v; ${one} }`, field.required ? 'else throw bail' : '')
            body.push('}', field.required ? 'else throw bail' : '')
        }
        return new Function(
            ...names,
            `return function write(m, d) {
                if (m === null || typeof m !== 'object' || d > ${maxDepth}) throw bail
                const p = Object.getPrototypeOf(m)
                if (p !== plain && p !== null) throw bail
                let n = 0, v
                ${body.join('\n')}
                for (const k in m) --n
                if (n !== 0) checkNames(type, m)
            }`,
        )(...values)
    }
    // Compile a message only when a value of it is first written.
    #child(type) {
        let write
        return (value, depth) => {
            if (value instanceof EncodedMessage) {
                if (value.type !== type) throw bail
                reserve(value.bytes.length + 10)
                bytes.set(value.bytes, at)
                at += value.bytes.length
            } else (write ??= this.#writer(type))(value, depth)
        }
    }
}
