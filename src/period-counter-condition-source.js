// Existing daily/weekly event shapes, separated from expression structure.
const shapes = new Map([
    [12001, 1],
    [11006, 1],
    [15000, 2],
    [15001, 2],
    [15002, 2],
    [13109, 3],
    [12002, 5],
    [15007, 3],
    [15071, 2],
    [15011, 1],
    [15014, 1],
    [15003, 3],
    [15004, 3],
    [12072, 2],
])
export function compilePeriodCounterSource(tokens) {
    const [kind, ...args] = tokens,
        target = args.at(-1)
    return shapes.get(kind) === args.length &&
        args.slice(0, -1).every((n) => n === 0) &&
        Number.isSafeInteger(target) &&
        target > 0
        ? { sourceKey: 'period-counter', target }
        : null
}
export function readPeriodCounterSource(ctx, leaf) {
    return leaf.sourceKey === 'period-counter' && ctx.period?.counts ? (ctx.period.counts[leaf.tokens[0]] ?? 0) : null
}
