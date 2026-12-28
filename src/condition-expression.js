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

export function evaluateConditionExpression(program, read, { readAll = true } = {}) {
    if (program.root.type === 'leaf') {
        const leaf = program.leaves[program.root.index],
            value = read(leaf)
        ensure(
            value === null || value === undefined || (Number.isSafeInteger(value) && value >= 0),
            'Invalid condition source value',
            ErrorCode.GameConfig,
        )
        const complete = value === null || value === undefined ? null : value >= leaf.target
        return { complete, values: [value], passed: [complete] }
    }
    const values = new Array(program.leaves.length),
        passed = new Array(program.leaves.length),
        seen = new Array(program.leaves.length)
    const at = (index) => {
        if (!seen[index]) {
            const value = read(program.leaves[index])
            ensure(
                value === null || value === undefined || (Number.isSafeInteger(value) && value >= 0),
                'Invalid condition source value',
                ErrorCode.GameConfig,
            )
            values[index] = value
            passed[index] = value === null || value === undefined ? null : value >= program.leaves[index].target
            seen[index] = true
        }
        return passed[index]
    }
    if (readAll) for (let i = 0; i < program.leaves.length; i++) at(i)
    const visit = (node) => {
        if (node.type === 'leaf') return at(node.index)
        const left = visit(node.left)
        if (!readAll && ((node.type === 'and' && left === false) || (node.type === 'or' && left === true))) return left
        const right = visit(node.right)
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
export function conditionProjection(program, target, scope) {
    if (!positive(target)) return null
    const only = (node, type) =>
        node.type === 'leaf' || (node.type === type && only(node.left, type) && only(node.right, type))
    if (
        scope === 'achievement' &&
        program.root.type === 'or' &&
        only(program.root, 'or') &&
        program.leaves.every((leaf) => leaf.target === target)
    )
        return 'any-count-vector'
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
    if (program.projection === 'any-count-vector') {
        // A known true alternative settles the goal even when a sibling
        // source is unavailable. Never invent a count for that sibling.
        const counts = result.values.every((v) => v != null)
            ? result.values.map((v) => Math.min(program.target, v))
            : null
        return { complete: result.complete, counts, value: counts ? Math.max(...counts) : program.target }
    }
    const value =
        program.projection === 'boolean'
            ? Number(result.complete)
            : Math.max(
                  ...result.values.filter((v) => v !== null && v !== undefined).map((v) => Math.min(program.target, v)),
              )
    return { complete: result.complete, counts: [value], value }
}
