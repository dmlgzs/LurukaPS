import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

// Source adapters compile leaves; this layer owns all boolean structure.
// Compile the entire tree, including both sides of OR, before exposing it.
export function compileConditionExpression(ast, resolve) {
    const leaves = []
    let nodes = 0
    const visit = (node, depth) => {
        if (++nodes > 64 || depth > 64) return null
        if (node?.type === 'leaf') {
            if (
                !Array.isArray(node.tokens) ||
                !node.tokens.length ||
                node.tokens.length > 16 ||
                !node.tokens.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff)
            )
                return null
            const source = resolve(node.tokens)
            if (!source || !positive(source.target)) return null
            const index = leaves.length
            leaves.push({ tokens: node.tokens.slice(), ...source })
            return { type: 'leaf', index }
        }
        if (node?.type !== 'and' && node?.type !== 'or') return null
        const left = visit(node.left, depth + 1),
            right = visit(node.right, depth + 1)
        return left && right ? { type: node.type, left, right } : null
    }
    const root = visit(ast, 0)
    return root ? { root, leaves } : null
}

export function evaluateConditionExpression(program, read) {
    const values = program.leaves.map((leaf) => read(leaf))
    ensure(
        values.every((v) => v === null || v === undefined || (Number.isSafeInteger(v) && v >= 0)),
        'Invalid condition source value',
        ErrorCode.GameConfig,
    )
    const passed = values.map((v, i) => (v === null || v === undefined ? null : v >= program.leaves[i].target))
    const visit = (node) => {
        if (node.type === 'leaf') return passed[node.index]
        const left = visit(node.left),
            right = visit(node.right)
        if (node.type === 'and') {
            if (left === false || right === false) return false
            return left === null || right === null ? null : true
        }
        if (left === true || right === true) return true
        return left === null || right === null ? null : false
    }
    return { complete: visit(program.root), values, passed }
}

// Projection is separate from truth. Do not assume every last token is a
// threshold or every table param is the number of leaves.
export function conditionProjection(program, target) {
    if (!positive(target)) return null
    const only = (node, type) =>
        node.type === 'leaf' || (node.type === type && only(node.left, type) && only(node.right, type))
    if (target === 1) return 'boolean'
    if (
        program.leaves.every((leaf) => leaf.target === 1) &&
        only(program.root, 'and') &&
        program.leaves.length === target
    )
        return 'all-one-vector'
    if (program.leaves.every((leaf) => leaf.target === target) && only(program.root, 'or')) return 'any-count'
    return null
}
export function projectConditionExpression(program, result) {
    if (!result || result.complete === null) return null
    if (program.projection === 'all-one-vector') {
        if (result.passed.some((v) => v === null)) return null
        const counts = result.passed.map(Number)
        return { complete: result.complete, counts, value: counts.reduce((a, b) => a + b, 0) }
    }
    const value =
        program.projection === 'boolean'
            ? Number(result.complete)
            : Math.max(
                  ...result.values.filter((v) => v !== null && v !== undefined).map((v) => Math.min(program.target, v)),
              )
    return { complete: result.complete, counts: [value], value }
}
