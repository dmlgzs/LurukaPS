import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import protobuf from 'protobufjs'
import { protocolSchemaShape, protocolSchemaOptions } from './protocol-schema.js'
import { applyProtocolCompatibility } from './protocol-compatibility.js'
import compiledCodecs from './protocol-codecs.js'
import { bindProtocolCodecs } from './protocol-static.js'
import { DirectEncoder, EncodedMessage } from './protocol-encoder.js'
import { installProtocolWireDefaults } from './protocol-wire-defaults.js'
import { resourcePath } from './runtime-paths.js'
const sourceTextBytes = (bytes, source) =>
    source?.textFingerprint === 'utf8-lf' ? Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n')) : bytes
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
    constructor(base, { codecs = compiledCodecs } = {}) {
        const protocolBytes = fs.readFileSync(resourcePath('configs/protocol.json', base))
        this.entries = JSON.parse(protocolBytes)
        if (!Array.isArray(this.entries)) throw Error('Invalid protocol entries')
        const sourceFile = resourcePath('configs/protocol-source.json', base)
        this.source = fs.existsSync(sourceFile) ? JSON.parse(fs.readFileSync(sourceFile)) : undefined
        this.clientVersion = this.source?.active ? this.source.clientVersion : undefined
        this.retiredNames = new Set(this.source?.active ? this.source.retiredNames : [])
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
        if (this.source) {
            const source = this.source
            if (
                source.schemaVersion !== 1 ||
                source.active !== true ||
                (source.textFingerprint !== undefined && source.textFingerprint !== 'utf8-lf') ||
                typeof source.clientVersion !== 'string' ||
                !source.clientVersion ||
                source.protocolEntries !== this.entries.length ||
                source.protocolSha256 !==
                    crypto.createHash('sha256').update(sourceTextBytes(protocolBytes, source)).digest('hex') ||
                !Array.isArray(source.retiredNames) ||
                source.retiredNames.some((name) => typeof name !== 'string' || !name || this.byName.has(name)) ||
                this.retiredNames.size !== source.retiredNames.length ||
                !Array.isArray(source.unknownRequestIds) ||
                new Set(source.unknownRequestIds).size !== source.unknownRequestIds.length ||
                source.unknownRequestIds.length !== this.unknownRequests.size ||
                source.unknownRequestIds.some((id) => !this.unknownRequests.has(id)) ||
                JSON.stringify(source.unknownRequestNames) !==
                    JSON.stringify(this.entries.filter((entry) => entry.reqUnknown).map((entry) => entry.name))
            )
                throw Error('Invalid active protocol source metadata')
        }
        const dir = resourcePath('proto/lua/proto', base)
        if (this.source?.idlFiles !== undefined) {
            const files = this.source.idlFiles
            const actualNames = fs
                .readdirSync(dir)
                .filter((name) => name.endsWith('.proto'))
                .sort()
            if (
                !Array.isArray(files) ||
                files.some((file) => typeof file.name !== 'string' || !/^[A-Za-z0-9_]+\.proto$/.test(file.name)) ||
                JSON.stringify(files.map((file) => file.name).sort()) !== JSON.stringify(actualNames)
            )
                throw Error('Invalid active protocol IDL manifest')
            for (const file of files) {
                const bytes = sourceTextBytes(fs.readFileSync(path.join(dir, file.name)), this.source)
                if (
                    file.bytes !== bytes.length ||
                    file.sha256 !== crypto.createHash('sha256').update(bytes).digest('hex')
                )
                    throw Error(`Active protocol IDL fingerprint mismatch ${file.name}`)
            }
        }
        this.root = new protobuf.Root()
        this.root.resolvePath = (_, target) => path.join(dir, path.basename(target))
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
        const signature = crypto.createHash('sha256')
        for (const f of fs
            .readdirSync(dir)
            .filter((f) => f.endsWith('.proto'))
            .sort()) {
            const text = fs.readFileSync(path.join(dir, f), 'utf8')
            signature.update(f).update('\0').update(text.replaceAll('\r\n', '\n')).update('\0')
            const parsed = protobuf.parse(text, { keepCase: true }).root.toJSON()
            merge(merged.nested, parsed.nested)
        }
        const compatibility = this.source?.serverCompatibility
        if (compatibility) {
            const binding = JSON.stringify(compatibility)
            if (crypto.createHash('sha256').update(binding).digest('hex') !== this.source.compatibilitySha256)
                throw Error('Invalid protocol compatibility fingerprint')
            applyProtocolCompatibility(compatibility, this.byId, this.unknownRequests, merged.nested)
            signature.update(binding)
        }
        this.codecSignature = signature.digest('hex')
        // Root.fromJSON resolves eagerly and generates constructors. Bind the
        // static constructors first so resolution populates their defaults.
        this.root = new protobuf.Root().addJSON(merged.nested)
        const activate =
            codecs?.signature === this.codecSignature ? bindProtocolCodecs(this.root, codecs.entries) : undefined
        if (codecs && !activate) console.warn('[protocol-codecs] IDL changed; using reflection codecs')
        this.root.resolveAll()
        for (const [key, schema] of [
            ['schemaSha256', protocolSchemaShape],
            ['schemaOptionsSha256', protocolSchemaOptions],
        ]) {
            if (
                this.source?.[key] !== undefined &&
                this.source[key] !==
                    crypto
                        .createHash('sha256')
                        .update(JSON.stringify(schema(this.root)))
                        .digest('hex')
            )
                throw Error(`Active protocol schema fingerprint mismatch ${key}`)
        }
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
        if (this.source && this.missing.length) throw Error('Active protocol has missing message definitions')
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
