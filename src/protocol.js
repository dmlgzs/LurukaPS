import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import protobuf from 'protobufjs'
import { applyProtocolCompatibility } from './protocol-compatibility.js'
import compiledCodecs from './protocol-codecs.js'
import { bindProtocolCodecs } from './protocol-static.js'
import { DirectEncoder, EncodedMessage } from './protocol-encoder.js'
import { installProtocolWireDefaults } from './protocol-wire-defaults.js'
import { resourcePath } from './runtime-paths.js'
// Keep protobufjs responsible for wire parsing. Convert decoded Long values
// without its repeated radix division or modifying the shared Long prototype.
const decimal = (n) => (n.high === 0 ? String(n.low >>> 0) : n.toBigInt().toString())
class ReportReader extends protobuf.BufferReader {
    uint64() {
        return decimal(super.uint64())
    }
    int64() {
        return decimal(super.int64())
    }
    sint64() {
        return decimal(super.sint64())
    }
}
function supportsReportReader(type, seen = new Set()) {
    if (seen.has(type)) return true
    seen.add(type)
    // Long map keys use protobufjs's binary key representation.
    return type.fieldsArray.every(
        (f) =>
            !f.map &&
            !['fixed64', 'sfixed64'].includes(f.type) &&
            (!(f.resolvedType instanceof protobuf.Type) || supportsReportReader(f.resolvedType, seen)),
    )
}
export class Protocol {
    #types = new Map()
    #prepared = new Set()
    #report
    #direct
    constructor(base, { codecs = compiledCodecs, prepareCodecs = false } = {}) {
        const protocolBytes = fs.readFileSync(resourcePath('configs/protocol.json', base))
        this.entries = JSON.parse(protocolBytes)
        if (!Array.isArray(this.entries)) throw Error('Invalid protocol entries')
        const file = resourcePath('configs/protocol-compatibility.json', base)
        const runtime = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : undefined
        this.clientVersion = runtime?.clientVersion
        this.retiredNames = new Set(runtime?.retiredNames)
        this.unknownRequests = new Set(
            this.entries.filter((entry) => entry.reqUnknown === true).map((entry) => entry.id),
        )
        this.byId = new Map(this.entries.map((e) => [e.id, e]))
        this.byName = new Map(this.entries.map((e) => [e.name, e]))
        if (this.byId.size !== this.entries.length || this.byName.size !== this.entries.length)
            throw Error('Duplicate protocol ID or name')
        for (const entry of this.entries) {
            if (
                !Number.isSafeInteger(entry.id) ||
                entry.id < 0 ||
                entry.id > 65535 ||
                typeof entry.name !== 'string' ||
                !entry.name ||
                (entry.reqUnknown !== undefined && entry.reqUnknown !== true) ||
                (entry.reqUnknown && Object.hasOwn(entry, 'req')) ||
                ['req', 'rsp'].some((side) => Object.hasOwn(entry, side) && typeof entry[side] !== 'string')
            )
                throw Error(`Invalid protocol entry ${entry.name ?? entry.id}`)
        }
        if (
            runtime &&
            (!Array.isArray(runtime.retiredNames) ||
                this.retiredNames.size !== runtime.retiredNames.length ||
                runtime.retiredNames.some((name) => typeof name !== 'string' || !name || this.byName.has(name)))
        )
            throw Error('Invalid retired protocol names')
        const dir = resourcePath('proto/lua/proto', base)
        const merged = { nested: {} }
        const merge = (target, source, prefix = '') => {
            for (const [name, value] of Object.entries(source)) {
                if (!target[name]) target[name] = value
                else if (value.nested && !value.fields && !value.values)
                    merge(target[name].nested, value.nested, `${prefix}.${name}`)
                else if (JSON.stringify(target[name]) !== JSON.stringify(value))
                    throw Error(`Conflicting protobuf definition ${prefix}.${name}`)
            }
        }
        const signature = codecs || prepareCodecs ? crypto.createHash('sha256') : null
        for (const f of fs
            .readdirSync(dir)
            .filter((f) => f.endsWith('.proto'))
            .sort()) {
            const text = fs.readFileSync(path.join(dir, f), 'utf8')
            signature?.update(f).update('\0').update(text.replaceAll('\r\n', '\n')).update('\0')
            const parsed = protobuf.parse(text, { keepCase: true }).root.toJSON()
            merge(merged.nested, parsed.nested)
        }
        if (runtime) {
            applyProtocolCompatibility(runtime, this.byId, this.unknownRequests, merged.nested)
            signature?.update(JSON.stringify([runtime.properties, runtime.teamValues]))
        }
        this.codecSignature = signature?.digest('hex')
        // Root.fromJSON resolves eagerly and generates constructors. Bind the
        // static constructors first so resolution populates their defaults.
        this.root = new protobuf.Root().addJSON(merged.nested)
        const activate =
            codecs && codecs.signature === this.codecSignature
                ? bindProtocolCodecs(this.root, codecs.entries)
                : undefined
        if (codecs && !activate) console.warn('[protocol-codecs] IDL changed; using reflection codecs')
        this.root.resolveAll()
        this.missing = []
        for (const e of this.entries)
            for (const side of ['req', 'rsp']) {
                if (e[side]) {
                    try {
                        this.root.lookupType(e[side])
                    } catch {
                        this.missing.push({ id: e.id, side, type: e[side] })
                    }
                }
            }
        if (runtime && this.missing.length) throw Error('Active protocol has missing message definitions')
        if (activate) this.#prepared = activate()
        this.staticCodecs = activate ? this.#prepared.size : 0
        this.#direct = new DirectEncoder(new Set([installProtocolWireDefaults(this.root, this.#prepared)]))
        const report = this.root.lookup('cs.BattleInfoReduce')
        if (report instanceof protobuf.Type && protobuf.util.Long?.prototype.toBigInt && supportsReportReader(report))
            this.#report = report
    }
    type(name) {
        const key = name.includes('.') ? name : `cs.${name}`
        if (!this.#types.has(key)) this.#types.set(key, this.root.lookupType(key))
        return this.#types.get(key)
    }
    prepare(names = this.entries.flatMap((entry) => [entry.req, entry.rsp]).filter(Boolean)) {
        const missing = new Set(this.missing.map((entry) => entry.type)),
            pending = new Set()
        const visit = (type) => {
            if (this.#prepared.has(type) || pending.has(type)) return
            pending.add(type)
            for (const field of type.fieldsArray)
                if (field.resolvedType instanceof protobuf.Type) visit(field.resolvedType)
        }
        for (const name of names) if (!missing.has(name)) visit(this.type(name))
        // protobufjs normally generates these functions on first use.
        // Prepare referenced message types before accepting connections,
        // without issuing game requests or relaxing any field checks.
        for (const type of pending) {
            type.setup()
            this.#prepared.add(type)
        }
        return this.#prepared.size
    }
    encode(name, value, prepare) {
        if (!name) return Buffer.alloc(0)
        const type = this.type(name)
        // Older local callers use CSUint32 for field 1 of both sign-ins.
        if (
            value?.u32 !== undefined &&
            (type.fullName === '.cs.CSDailySignReward' || type.fullName === '.cs.CSVersionSignReward') &&
            Object.keys(value).length === 1
        )
            value = { activity_id: value.u32 }
        const direct = typeof prepare === 'function' ? null : this.#direct.encode(type, value)
        if (direct) return direct
        value = this.#expand(type, value)
        // Reject silently discarded field names, including nested objects.
        this.checkFields(type, value)
        const msg = type.fromObject(value)
        const error = type.verify(msg)
        if (error) throw Error(`${name}: ${error}`)
        if (typeof prepare === 'function') return prepare(type, msg)
        return Buffer.from(type.encode(msg).finish())
    }
    // The type of the entries in one list of a server message.
    rowType(name, path) {
        let type = this.type(this.byName.get(name).rsp)
        for (const field of path) type = type.fields[field].resolve().resolvedType
        return type
    }
    encodeRow(type, value) {
        return this.#direct.encode(type, value)
    }
    // protobufjs needs the fields of a message that is already encoded.
    #expand(type, value, depth = 0) {
        if (value instanceof EncodedMessage) return this.decode(type.fullName, value.bytes)
        if (depth > 2 || value === null || typeof value !== 'object') return value
        let copy
        for (const key of Object.keys(value)) {
            const field = type.fields[key],
                item = value[key]
            if (!(field?.resolvedType instanceof protobuf.Type) || field.map || !item) continue
            const next = Array.isArray(item)
                ? item.some((row) => row instanceof EncodedMessage)
                    ? item.map((row) => this.#expand(field.resolvedType, row, depth + 1))
                    : item
                : this.#expand(field.resolvedType, item, depth + 1)
            if (next !== item) (copy ??= { ...value })[key] = next
        }
        return copy ?? value
    }
    checkFields(type, value) {
        // Preserve eager value reads before walking children, without per-entry
        // pairs or a temporary array for each singular message.
        const keys = Object.keys(value),
            values = new Array(keys.length)
        for (let i = 0; i < keys.length; i++) values[i] = value[keys[i]]
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i],
                v = values[i],
                f = type.fields[key]
            if (!f) throw Error(`Unknown field ${type.fullName}.${key}`)
            if (f.resolvedType instanceof protobuf.Type && v != null) {
                if (f.repeated || f.map)
                    for (const item of f.repeated ? v : Object.values(v)) this.checkFields(f.resolvedType, item)
                else this.checkFields(f.resolvedType, v)
            }
        }
    }
    decode(name, bytes) {
        if (!name) {
            if (bytes.length) throw Error('Unexpected request payload')
            return {}
        }
        const type = this.type(name)
        const fast = type === this.#report && Buffer.isBuffer(bytes)
        return type.toObject(type.decode(fast ? new ReportReader(bytes) : bytes), {
            longs: fast ? undefined : String,
            bytes: String,
            defaults: false,
            arrays: true,
            objects: true,
        })
    }
}
