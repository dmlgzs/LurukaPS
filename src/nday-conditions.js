import { readDraftField } from './dirty-rows.js'
import { crisisClearCount } from './crisis-dungeons.js'
import { claimedJourneyPoints } from './journey.js'
import { journeyAbyssRule, journeyAbyssValue } from './journey-abyss.js'
import { journeyDuelAreaRule, journeyDuelAreaValue } from './journey-duel-area.js'
import { worldCollectionProgressRule, worldCollectionProgressValue } from './world-collection-progress.js'
import { teachingGroupCompleted } from './teaching-completion.js'
import { treePlantRule, treePlantValue } from './tree-plant-progress.js'
import { duelVictoryRule, duelVictoryValue } from './novice-duel-victory.js'

// The seven-day list uses its own selectors. The tree goal names the same
// seed item as the journey condition, but accepts only actual tree plantings.
const tree = ([, seed, count]) => [12058, seed, count]
export function ndayRule(tables, tokens) {
    const [kind, a, b] = tokens
    const target = kind === 13111 ? 1 : tokens.at(-1)
    if (!Number.isSafeInteger(target) || target < 1) return null
    const rule = { sourceKey: 'nday', target }
    switch (kind) {
        case 15007:
            return tokens.length === 4 && a === 0 && b === 0 ? rule : null
        case 15014:
        case 15059:
            return tokens.length === 2 ? rule : null
        case 15016:
            return tokens.length === 4 && b === 0 && tables.get('train_task').some((r) => r.groupType === a)
                ? rule
                : null
        case 15015:
            return duelVictoryRule(tables, tokens) ? rule : null
        case 13039:
            return worldCollectionProgressRule(tables, tokens) ? rule : null
        case 12025:
            return tokens.length === 3 && treePlantRule(tables, tree(tokens)) ? rule : null
        case 13111:
            return journeyAbyssRule(tables, tokens) ? rule : null
        case 12100:
            return journeyDuelAreaRule(tables, tokens) ? rule : null
        default:
            return null
    }
}

// Facts live for one snapshot. All thresholds for a source share the same
// read, including the seven Star Journey goals (jump 10063, pageStarJourney).
export function readNday({ tables, state, facts }, tokens) {
    const [kind, a] = tokens
    switch (kind) {
        case 15059:
            if (!facts.has(kind))
                facts.set(
                    kind,
                    claimedJourneyPoints(
                        tables.get('journey_task_target'),
                        readDraftField(readDraftField(state, 'journey'), 'targets'),
                    ),
                )
            return facts.get(kind)
        case 15007:
            if (!facts.has(kind)) facts.set(kind, crisisClearCount(state))
            return facts.get(kind)
        case 15014:
            return readDraftField(state, 'dailyActive')?.eliteDefeatsOrCaptures ?? 0
        case 15016:
            return teachingGroupCompleted(tables, state, a)
        case 15015:
            return duelVictoryValue(tables, state, tokens, facts)
        case 13039:
            return worldCollectionProgressValue(tables, state, tokens, facts)
        case 12025:
            return treePlantValue(tables, state, tree(tokens), facts)
        case 13111:
            return journeyAbyssValue(tables, state, a)
        case 12100:
            return journeyDuelAreaValue(tables, state, tokens, facts)
        default:
            return null
    }
}
