// Offline extraction audits only. The server never imports this module.
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { protocolSchemaShape, protocolSchemaOptions } from '../src/protocol-schema.js'
const sourceTextBytes = (bytes, source) =>
    source?.textFingerprint === 'utf8-lf' ? Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n')) : bytes

export function auditProtocolSource(base, protocol, source) {
    const protocolBytes = fs.readFileSync(path.join(base, 'configs/protocol.json'))
    const dir = path.join(base, 'proto/lua/proto')
    const retiredNames = new Set(source.retiredNames)
    if (source) {
        if (
            source.schemaVersion !== 1 ||
            source.active !== true ||
            (source.textFingerprint !== undefined && source.textFingerprint !== 'utf8-lf') ||
            typeof source.clientVersion !== 'string' ||
            !source.clientVersion ||
            source.protocolEntries !== protocol.entries.length ||
            source.protocolSha256 !==
                crypto.createHash('sha256').update(sourceTextBytes(protocolBytes, source)).digest('hex') ||
            !Array.isArray(source.retiredNames) ||
            source.retiredNames.some((name) => typeof name !== 'string' || !name || protocol.byName.has(name)) ||
            retiredNames.size !== source.retiredNames.length ||
            !Array.isArray(source.unknownRequestIds) ||
            new Set(source.unknownRequestIds).size !== source.unknownRequestIds.length ||
            source.unknownRequestIds.length !== protocol.unknownRequests.size ||
            source.unknownRequestIds.some((id) => !protocol.unknownRequests.has(id)) ||
            JSON.stringify(source.unknownRequestNames) !==
                JSON.stringify(protocol.entries.filter((entry) => entry.reqUnknown).map((entry) => entry.name))
        )
            throw Error('Invalid active protocol source metadata')
    }

    if (source?.idlFiles !== undefined) {
        const files = source.idlFiles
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
            const bytes = sourceTextBytes(fs.readFileSync(path.join(dir, file.name)), source)
            if (file.bytes !== bytes.length || file.sha256 !== crypto.createHash('sha256').update(bytes).digest('hex'))
                throw Error(`Active protocol IDL fingerprint mismatch ${file.name}`)
        }
    }

    for (const [key, schema] of [
        ['schemaSha256', protocolSchemaShape],
        ['schemaOptionsSha256', protocolSchemaOptions],
    ]) {
        if (
            source?.[key] !== undefined &&
            source[key] !==
                crypto
                    .createHash('sha256')
                    .update(JSON.stringify(schema(protocol.root)))
                    .digest('hex')
        )
            throw Error(`Active protocol schema fingerprint mismatch ${key}`)
    }

    if (protocol.missing.length) throw Error('Active protocol has missing message definitions')
    return retiredNames
}
