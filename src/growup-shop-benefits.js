import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import mapping from '../configs/growup-shop-effects-local.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { grantGrowupStatus } from './growup-status-charges.js'
import { recoverGrowupStamina } from './growup-recovery.js'
import { addGrowupTrainingExperience } from './growup-training-exp.js'
import { offerGrowupEvent } from './growup-event-offer.js'
import { growupAttributeReward } from './growup-reward-modifiers.js'

const caches = new WeakMap()
export function growupShopBenefit(tables, good) {
    let cache = caches.get(tables)
    if (!cache) caches.set(tables, (cache = new Map()))
    const key = `${good.systemId}:${good.id}`
    if (cache.has(key)) return cache.get(key)
    const entry = mapping.entries[key],
        source = entry?.source,
        valid =
            mapping.origin === 'LOCAL' &&
            mapping.humanApproved === true &&
            entry?.supported === true &&
            source.name === good.name &&
            source.type === good.type &&
            source.goodstype === good.goodstype &&
            source.systemId === good.systemId &&
            source.descriptionSha256 === createHash('sha256').update(good.desc).digest('hex') &&
            entry.dependencies.every(({ table, identity, row }) =>
                isDeepStrictEqual(
                    tables
                        .get(table)
                        .find((item) => Object.entries(identity).every(([field, value]) => item[field] === value)),
                    row,
                ),
            )
    const result = valid ? entry.commands : null
    cache.set(key, result)
    if (!valid)
        console.warn(
            '[growup-shop]',
            JSON.stringify({
                event: 'disabled-benefit',
                systemId: good.systemId,
                goodId: good.id,
                reason: entry?.supported ? 'referenced-benefit-definition-changed' : 'unresolved-benefit',
                action: 'not-for-sale-no-charge',
            }),
        )
    return result
}

export function growupShopBenefitAvailable(g, commands) {
    return (
        commands &&
        commands.every(
            (command) =>
                command.kind !== 'train-experience' ||
                g.train_options.some(
                    (option) => option.train_option_id === command.option && option.train_lv === command.requiresLevel,
                ),
        )
    )
}

function observedBenefit(g, command) {
    if (command.observed === undefined) return command
    const rows = command.observed,
        uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
    ensure(
        Array.isArray(rows) &&
            rows.length <= 32 &&
            rows.every(
                (row) =>
                    row &&
                    uint(row.startingId) &&
                    row.startingId > 0 &&
                    uint(row.difficulty) &&
                    (command.kind === 'stamina'
                        ? uint(row.amount) && row.source === undefined
                        : command.kind === 'attributes' && row.source === 2 && row.amount === undefined),
            ) &&
            new Set(rows.map((row) => `${row.startingId}:${row.difficulty}`)).size === rows.length,
        'Observed cultivation shop benefit scope is malformed',
        ErrorCode.GameConfig,
    )
    const row = rows.find(
        (row) => row.startingId === g.cur_starting_id && row.difficulty === (g.cur_starting_difficult_lv ?? 0),
    )
    return row ? { ...command, ...row } : command
}

export function applyGrowupShopBenefits(system, entry, id, commands, randomInt) {
    const g = entry.growup
    for (const configured of commands) {
        const command = observedBenefit(g, configured)
        if (command.kind === 'stamina') recoverGrowupStamina(system.tables, g, id, command.amount)
        else if (command.kind === 'mood') {
            const levels = system.tables
                .get('game_events_cul_mood')
                .filter((row) => row.systemId === id)
                .map((row) => row.moodLevel)
            ensure(levels.length, 'Cultivation shop mood definition is unavailable', ErrorCode.GameConfig)
            g.growup_mood.mood_level = Math.min(Math.max(...levels), g.growup_mood.mood_level + command.amount)
        } else if (command.kind === 'attributes') {
            for (const [key, value] of Object.entries(command.values)) {
                const target = g.growup_train_attr.find((row) => row.attr_id === Number(key))
                ensure(target, 'Cultivation shop attribute is unavailable', ErrorCode.GameConfig)
                const amount = growupAttributeReward(system.tables, g, id, command.source ?? 0, value)
                target.attr_value = Math.min(system.config(id).maxAttr, target.attr_value + amount)
            }
        } else if (command.kind === 'status') {
            const row = system.tables
                .get('game_events_cul_status')
                .find((row) => row.activityid === id && row.statusID === command.id)
            ensure(row, 'Cultivation shop status is unavailable', ErrorCode.GameConfig)
            grantGrowupStatus(g, row, entry)
        } else if (command.kind === 'train-experience')
            addGrowupTrainingExperience(system.tables, g, id, command.option, command.amount, { countGlobal: false })
        else if (command.kind === 'random') {
            ensure(command.outcomes.length, 'Cultivation shop random outcomes are unavailable', ErrorCode.GameConfig)
            applyGrowupShopBenefits(system, entry, id, command.outcomes[randomInt(command.outcomes.length)], randomInt)
        } else if (command.kind === 'wanted') {
            const wanted = system.tables
                .get('game_events_cul_event_wanted')
                .find((row) => row.systemid === id && row.id === command.definitionId)
            ensure(wanted, 'Cultivation wanted definition is unavailable', ErrorCode.GameConfig)
            offerGrowupEvent(system, g, id, Number(wanted.eventid.split('|')[0]))
        } else ensure(false, 'Unsupported LOCAL cultivation shop benefit', ErrorCode.FunctionClosed)
    }
}
