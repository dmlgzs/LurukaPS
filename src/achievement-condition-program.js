import { compileCurrentFinishCondition, evaluateCurrentFinishCondition } from './finish-condition-service.js'
function text(node) {
    if (node?.type === 'leaf') return node.tokens.join('#')
    if (node?.type === 'and' || node?.type === 'or')
        return '(' + text(node.left) + ')' + (node.type === 'and' ? '&&' : '||') + '(' + text(node.right) + ')'
    return ''
}
export function compileAchievementConditionProgram(tables, ast, target) {
    const program = compileCurrentFinishCondition(tables, text(ast), { scope: 'achievement', target })
    return program.supported ? program : null
}
export function achievementConditionProgramValue(tables, state, program, facts = new Map()) {
    return evaluateCurrentFinishCondition(program, { tables, state, facts })
}
