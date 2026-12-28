import { parseFinishCondition } from './finish-condition-parser.js'
import {
    compileConditionExpression,
    conditionProjection,
    evaluateConditionExpression,
    projectConditionExpression,
} from './condition-expression.js'

// Every caller supplies trusted data adapters, not its own boolean language.
// Scope identifies the parent ledger (day/week/event/lifetime). It must never
// be inferred from a condition ID or a client-supplied expression.
export function compileFinishCondition(text, { target, scope, resolve }) {
    const ast = parseFinishCondition(text),
        unavailable = []
    if (!ast) return { ast: null, supported: false, scope, unavailable: [{ reason: text === '' ? 'empty' : 'syntax' }] }
    const program = compileConditionExpression(ast, (tokens) => {
        const source = resolve(tokens, { root: ast.type === 'leaf', target })
        if (!source) unavailable.push({ kind: tokens[0], tokens: tokens.slice(), reason: 'source-or-arguments' })
        return source
    })
    if (!program) return { ast, supported: false, scope, unavailable }
    const total = target ?? (ast.type === 'leaf' ? program.leaves[0].target : 1)
    if (!Number.isSafeInteger(total) || total <= 0)
        return { ast, supported: false, scope, unavailable: [{ reason: 'display-target' }] }
    return {
        ...program,
        ast,
        supported: true,
        scope,
        target: total,
        unavailable,
        projection: conditionProjection(program, total, scope) ?? 'truth-only',
    }
}

export function evaluateFinishCondition(program, read) {
    if (!program?.supported) return { complete: null, value: null, rawValue: null, counts: null }
    const result = evaluateConditionExpression(program, read, {
        readAll: program.projection === 'all-one-vector' || program.projection === 'any-count-vector',
    })
    if (result.complete === null) return { ...result, value: null, rawValue: null, counts: null }
    const projected =
        program.projection === 'truth-only'
            ? { value: result.complete ? program.target : 0, counts: [result.complete ? program.target : 0] }
            : projectConditionExpression(program, result)
    return {
        ...result,
        value: null,
        counts: null,
        ...projected,
        rawValue: program.ast.type === 'leaf' ? result.values[0] : (projected?.value ?? null),
    }
}

const leafLists = new WeakMap(),
    emptyLeaves = Object.freeze([])
export function finishConditionLeaves(text) {
    const ast = parseFinishCondition(text)
    if (!ast) return emptyLeaves
    if (leafLists.has(ast)) return leafLists.get(ast)
    const leaves = [],
        pending = [ast]
    while (pending.length) {
        const node = pending.pop()
        if (node.type === 'leaf') leaves.push(node.tokens)
        else pending.push(node.right, node.left)
    }
    const result = Object.freeze(leaves)
    leafLists.set(ast, result)
    return result
}
export const finishConditionHasKind = (text, kind) => finishConditionLeaves(text).some((tokens) => tokens[0] === kind)
export function sameFinishConditionLeaf(text, tokens) {
    const ast = parseFinishCondition(text)
    return ast?.type === 'leaf' && ast.tokens.length === tokens.length && ast.tokens.every((v, i) => v === tokens[i])
}
