import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// One cumulative experience model for training, authored effects and LOCAL
// shop equipment. Equipment never consumes a training action or grants bond.
export function addGrowupTrainingExperience(tables, g, systemId, optionId, amount, { countGlobal = true } = {}) {
    const option = g.train_options.find((row) => row.train_option_id === optionId),
        levels = tables
            .get('game_events_cul_train')
            .filter((row) => row.systemId === systemId && row.trainOption === optionId)
            .sort((a, b) => a.trainLevel - b.trainLevel)
    ensure(
        option &&
            levels.length &&
            Number.isSafeInteger(amount) &&
            amount >= 0 &&
            Number.isSafeInteger(option.train_exp + amount) &&
            Number.isSafeInteger(g.growup_train_exp + amount),
        'Invalid cultivation training experience',
        ErrorCode.GameConfig,
    )
    option.train_exp += amount
    if (countGlobal) g.growup_train_exp += amount
    for (const level of levels)
        if (level.trainLevel > option.train_lv && option.train_exp >= level.needEXP) option.train_lv = level.trainLevel
    return option
}
