import { achievementSourceFields } from './achievement-write-sources.js'
import { registeredFinishSourceKeys } from './finish-condition-sources.js'
import { collectionNamesUnder } from './entity-layout.js'

const cell = (path, fields) => ({
    source: '@state',
    key: path,
    ...(fields
        ? { test: (row) => fields.some((field) => !Object.is(row.before?.value?.[field], row.after?.value?.[field])) }
        : {}),
    ...(fields ? { inputFields: fields } : {}),
})
export function recordedRequestInputs(receipt) {
    const paths = new Set()
    for (const path of receipt.keys()) {
        if (!path.startsWith('@achievement:')) paths.add(path)
        else {
            const fields = achievementSourceFields(path.slice(13))
            for (const field of fields.length ? fields : ['*']) paths.add(field)
        }
    }
    return [...paths]
}
const entity = (source, fields, test) => ({ source, fields, ...(test ? { test } : {}) })
const heroes = () => [
    entity('player.heros_info.heros'),
    cell('player.heros_info.heros'),
    cell('trialGroup'),
    cell('abyssRun'),
    cell('cultTrial'),
]
const inventory = () => [
    entity('player.sbag_infos.items', ['itemnum', 'itemid', 'itemtype', 'deadtime']),
    cell('mallDebtPack'),
]
const wornKinds = new Set([12275, 13036, 15034, 16018])
// Journey-only readers are deliberately not registered as another scope's
// finishCondition evaluator. These declarations mirror their existing inputs.
const journeyInputs = new Map([
    [12067, ['simpleProduced']],
    [12235, ['player.heros_info.heros', 'player.soulessence_infos.soulessences']],
    [12027, ['home']],
    [12070, ['home', 'pets']],
    [13039, ['home']],
    [12253, ['crisisDungeons']],
    [13099, ['homeExchange']],
    [12240, ['mutationChoiceProgress']],
    [15042, ['pets', 'player.group_mgrs', 'trialGroup', 'abyssRun', 'cultTrial']],
    [13111, ['abyss']],
    [13071, ['npcDuelConditionProgress']],
    [15071, ['npcDuelConditionProgress']],
    [12062, ['farmHarvestProgress']],
    [12092, ['home', 'player.heros_info.heros']],
    [11002, ['hatchSuccessProgress', 'hatchReceipts']],
    [15027, ['homeAggregateClaimProgress']],
    [12247, ['home', 'pets', 'trialGroup', 'abyssRun', 'cultTrial', 'kiboDuelTrialProfiles']],
    [12058, ['home']],
    [15012, ['resourceSpendingProgress']],
    [16074, ['homeExchange']],
    [12061, ['shopPurchases']],
    [13110, ['petPuzzleProgress']],
    [16073, ['heroPhotoProgress']],
    [15000, ['levelUpSuccesses']],
    [15001, ['levelUpSuccesses']],
    [15038, ['player.heros_info.heros', 'player.soulessence_infos.soulessences', 'player.group_mgrs', 'trialGroup']],
    [12227, ['heroGiftProgress']],
    [12228, ['heroGiftProgress']],
    [12229, ['player.heros_info.heros']],
    [12040, ['pets', 'petHandbook', 'recordPets', 'trialGroup', 'cultTrial', 'abyssRun']],
    [12026, ['petEvolutionHistory']],
    [2503, ['petFruitUseProgress']],
    [16016, ['petFruitUseProgress']],
    [13044, ['entrust']],
    [13124, ['abyss']],
    [15070, ['teachingRecords', 'kiboDuelRecords']],
    [12100, ['kiboDuelAreas']],
])
function ornament(tables, tokens) {
    const kind = tokens[0]
    if (kind === 12212) return [cell('ornamentEnhanceProgress', ['count'])]
    const fields = [13005, 13036].includes(kind)
        ? ['lv', 'id', 'trial', 'trail']
        : kind === 12275
          ? ['id', 'trial', 'trail', 'wear_hero']
          : ['grade', 'id', 'trial', 'trail']
    if (wornKinds.has(kind) && !fields.includes('wear_hero')) fields.push('wear_hero')
    const test = [13005, 13036].includes(kind)
        ? (row) => {
              const qualifies = (item) =>
                  !!item &&
                  !item.trial &&
                  !item.trail &&
                  (kind !== 13005 || !tokens[1] || tables.find('accessory', item.id)?.rarity === tokens[1]) &&
                  (item.lv ?? 0) >= tokens[kind === 13005 ? 2 : 1]
              return qualifies(row.before) !== qualifies(row.after) || row.fields.some((field) => field !== 'lv')
          }
        : undefined
    return [entity('ornaments', fields, test), ...(wornKinds.has(kind) ? heroes() : [])]
}
function roots(paths) {
    return paths.flatMap((path) =>
        path === 'player'
            ? [
                  cell('player.basic_info', ['id', 'lv']),
                  cell('player.group_mgrs'),
                  ...heroes(),
                  entity('player.soulessence_infos.soulessences'),
              ]
            : path === 'pets'
              ? [entity('pets'), cell('pets')]
              : path === 'ornaments'
                ? [entity('ornaments'), cell('ornaments')]
                : [
                      cell(path),
                      ...collectionNamesUnder(path).map((source) =>
                          entity(
                              source,
                              undefined,
                              source === 'home'
                                  ? (row) =>
                                        row.operation !== 'update' ||
                                        row.fields.some((field) => field !== 'productionWork')
                                  : undefined,
                          ),
                      ),
                  ],
    )
}
export function conditionDependencies(tables, leaf) {
    const key = leaf.sourceKey,
        tokens = leaf.tokens ?? []
    if (key === 'ornaments') return ornament(tables, tokens)
    if (key === 'shared-counter') {
        if (tokens[0] === 13002) return heroes()
        if (tokens[0] === 13006) return [entity('player.soulessence_infos.soulessences')]
        if (tokens[0] === 13035) return roots(['pets', 'trialGroup'])
        return [cell('noviceCounters', [tokens[0] === 11006 ? 'staminaSpent' : 'captures'])]
    }
    if (key === 'level') return [cell('player.basic_info', ['lv'])]
    if (['hero-roster', 'hero-count', 'hero-rank', 'hero-favor'].includes(key)) return heroes()
    if (key === 'card-stock')
        return inventory().map((read) =>
            read.source !== 'player.sbag_infos.items'
                ? read
                : {
                      ...read,
                      test: (row) =>
                          [row.before, row.after].some(
                              (item) => tables.find('common_item', item?.itemid)?.type === 410,
                          ),
                  },
        )
    if (key === 'period-counter')
        return [
            {
                source: '@state',
                key: 'dailyActive',
                test: (row) =>
                    (leaf.taskType ? [leaf.taskType === 1 ? 'day' : 'week'] : ['day', 'week']).some(
                        (name) =>
                            row.before?.value?.[name]?.key !== row.after?.value?.[name]?.key ||
                            row.before?.value?.[name]?.counts?.[tokens[0]] !==
                                row.after?.value?.[name]?.counts?.[tokens[0]],
                    ),
            },
        ]
    if (key === 'resource-spending') return [cell('resourceSpendingProgress')]
    if (key === 'home-currency') return [cell('homeCurrencyAcquisition')]
    const fields = achievementSourceFields(key).filter((path) => path !== 'achievements')
    if (fields.length) return roots(fields)
    // Unclassified providers are visible in the audit. They retain conservative
    // execution, rather than silently dropping an implemented condition.
    return null
}
export function journeyDependencies(tables, row) {
    if (row.tokens[0] === 15012) {
        const key = row.tokens[1] + ':' + row.tokens[2]
        return [
            {
                source: '@state',
                key: 'resourceSpendingProgress',
                test: (change) => change.before?.value?.counts?.[key] !== change.after?.value?.counts?.[key],
            },
        ]
    }
    const inputs = journeyInputs.get(row.tokens[0])
    if (inputs) return roots(inputs)
    const keys = registeredFinishSourceKeys(row.tokens[0])
    const reads = keys.map((sourceKey) => conditionDependencies(tables, { sourceKey, tokens: row.tokens }))
    return keys.length && reads.every(Boolean) ? reads.flat() : null
}
export const conservativeConditionDependencies = [
    { source: '@state' },
    { source: 'ornaments' },
    { source: 'player.sbag_infos.items' },
    { source: 'journey.targets' },
    { source: 'journey' },
    { source: 'achievements.entries' },
    { source: 'achievements' },
]
