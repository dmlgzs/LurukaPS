import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { preparedSystemFlags } from './system-access.js'
import { conditionTimeRule } from './condition-time.js'
import display from '../configs/journey-display-policy.json' with { type: 'json' }

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const parse = (text) =>
    String(text || '')
        .split('|')
        .filter(Boolean)
        .map((rule) => rule.split('#').map(Number))
export function compileJourneyUnlocks(tables, text) {
    return parse(text).map((rule) => {
        ensure(rule.every(uint), 'Malformed journey unlock configuration', ErrorCode.JourneyConfError)
        if (rule[0] === 2554)
            ensure(
                rule.length === 3 &&
                    rule[1] > 0 &&
                    rule[2] <= 1 &&
                    tables.find('common_condition', 2554)?.name === 'WorldMapUnlock',
                'Invalid journey map selector',
                ErrorCode.JourneyConfError,
            )
        if (rule[0] === 16075)
            ensure(conditionTimeRule(tables, rule), 'Malformed journey time condition', ErrorCode.JourneyConfError)
        if (rule[0] === 2008)
            ensure(
                rule.length === 2 &&
                    rule[1] > 0 &&
                    tables.find('task', rule[1]) &&
                    tables.find('common_condition', rule[0])?.name === 'GetTask',
                'Malformed journey active-task condition',
                ErrorCode.JourneyConfError,
            )
        if (rule[0] === 15017)
            ensure(
                rule.length === 2 && rule[1] > 0 && tables.find('home_level', rule[1]),
                'Invalid journey home level selector',
                ErrorCode.JourneyConfError,
            )
        if (rule[0] === 61001)
            ensure(
                rule.length === 3 &&
                    rule[1] > 0 &&
                    rule[2] > 0 &&
                    tables
                        .get('reputation_level')
                        .some((row) => row.reputationId === rule[1] && row.reputationlevel === rule[2]),
                'Invalid journey reputation selector',
                ErrorCode.JourneyConfError,
            )
        if (rule[0] === 12042)
            ensure(
                rule.length === 2 && rule[1] > 0 && tables.find('system_unlock', rule[1]),
                'Invalid journey system selector',
                ErrorCode.JourneyConfError,
            )
        return rule
    })
}

export function journeyRegularStage(tables) {
    if (!display.recommendBeforeRegularStage) return []
    const text = tables.get('game').find((row) => row.title === 'JOURNEY_REGULAR_STAGE_UNLOCK_CONDI')?.value
    // Never default to the beginner page when the optional display selector
    // disappears or changes shape in a later catalogue.
    if (
        typeof text === 'string' &&
        /^12042#[1-9]\d*$/.test(text) &&
        tables.find('system_unlock', Number(text.split('#')[1]))
    )
        return compileJourneyUnlocks(tables, text)
    console.warn('[journey] Unsupported regular-stage display condition', text)
    return []
}

export function journeySystemFacts(tables, ids, state) {
    // No prepared authority still means closed; never infer a permanent grant
    // from the initial condition or a missing public bitmap.
    return preparedSystemFlags(tables, state, ids) ?? new Map(ids.map((id) => [id, false]))
}

export function journeyReputationFacts(model, state) {
    return new Map(
        model.sourceReputationIds.map((id) => {
            const value = state.reputations?.[id]?.level ?? 0
            ensure(uint(value), 'Malformed journey reputation level', ErrorCode.GameConfig)
            return [id, value]
        }),
    )
}
