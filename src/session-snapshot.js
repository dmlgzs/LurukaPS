import { deserialize, Serializer, Deserializer } from 'node:v8'

function sealV8(value) {
    const writer = new Serializer()
    writer.writeHeader()
    writer.writeValue(value)
    return writer.releaseBuffer()
}
function openV8(bytes) {
    const reader = new Deserializer(bytes)
    reader.readHeader()
    return reader.readValue()
}

// Private, process-only snapshots: never a persistent or cross-runtime format.
// Match V8's base Serializer: Buffer views restore as Uint8Array. Bun's
// node:v8.serialize adds a recursive DefaultSerializer Buffer-tagging pass,
// which is unnecessary here. Keep the native JSC bytes behind this boundary.
// Decoding can return views into its input, so every reader owns its bytes.
const bunSerialize = process.versions.bun ? process.getBuiltinModule('bun:jsc').serialize : null
export const sessionSnapshotCodec = process.versions.bun ? 'bun' : 'v8'
export const sealSession = bunSerialize ? (value) => bunSerialize(value, { binaryType: 'nodebuffer' }) : sealV8
export const openSession = process.versions.bun ? (bytes) => deserialize(Buffer.from(bytes)) : openV8
