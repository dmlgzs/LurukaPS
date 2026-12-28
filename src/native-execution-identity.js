// Current BattleVerifyService.CreateBattleIndex: player high32 / positive
// process counter low31. This is not the Buff UID time16/element16 layout.
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    counter = (n) => uint(n) && n > 0 && n < 0x7fffffff
export function nativeExecutionIndex(value, owner) {
    if (!uint(owner) || !owner || typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) return null
    const n = BigInt(value)
    return n <= 0xffffffffffffffffn && n >> 32n === BigInt(owner) && counter(Number(n & 0xffffffffn)) ? n : null
}
export function nativeExecutionReceiptCounter(receipt, connection) {
    if (receipt === undefined) return 0
    if (
        !receipt ||
        typeof receipt !== 'object' ||
        Array.isArray(receipt) ||
        receipt.version !== 1 ||
        typeof receipt.connection !== 'string' ||
        !/^[a-f0-9]{64}$/.test(receipt.connection) ||
        !counter(receipt.counter)
    )
        return null
    return receipt.connection === connection ? receipt.counter : 0
}
