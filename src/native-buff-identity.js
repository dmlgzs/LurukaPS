// Current BuffService.GetElementIndex: player high32, then unsigned time16 /
// element16. Neither an entity GUID nor the31-bit skill/bullet battle counter.
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    validCounter = (n) => uint(n) && n > 0 && (n & 0xffff) !== 0 && n >>> 16 < 0xffff

export function nativeBuffCounter(value, owner) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value) || !uint(owner) || !owner) return null
    const id = BigInt(value)
    if (id > 0xffffffffffffffffn || id >> 32n !== BigInt(owner)) return null
    const counter = Number(id & 0xffffffffn)
    return validCounter(counter) ? counter : null
}

export function nativeBuffReceiptCounter(marker, connection) {
    if (marker === undefined) return 0
    if (
        !marker ||
        typeof marker !== 'object' ||
        Array.isArray(marker) ||
        marker.version !== 1 ||
        typeof marker.connection !== 'string' ||
        !/^[a-f0-9]{64}$/.test(marker.connection) ||
        !validCounter(marker.counter)
    )
        return null
    return marker.connection === connection ? marker.counter : 0
}
