import { growupCondition } from './growup-conditions.js'
import { addGrowupTrainingExperience } from './growup-training-exp.js'
import { advanceGrowupStatusCounts, growupCountModifier } from './growup-status-counts.js'
import { offerGrowupEvent } from './growup-event-offer.js'
import {
    growupDefinitions,
    growupEffects,
    growupStatus,
    growupStarting,
    growupStaminaLimit,
    growupActiveEffects,
    growupTrialAvailable,
} from './growup-definition-index.js'
import {
    initializeGrowupFinance,
    gainGrowupMoney,
    spendGrowupMoney,
    growupTrainingPrice,
    addGrowupStageDebt,
    growupFinanceState,
} from './growup-finance.js'
import { addGrowupCounter } from './growup-counters.js'
import { ErrorCode } from './error-codes.js'
import { hasGrowupAssistant } from './growup-assistant-state.js'
import { recoverGrowupStamina } from './growup-recovery.js'
import { growupAttributeReward } from './growup-reward-modifiers.js'
import { grantGrowupStatus, consumeGrowupTrainingCharges, retainGrowupStatusAfterDay } from './growup-status-charges.js'
import { ensure } from './handlers/common.js'
import { randomInt as secureRandomInt } from 'node:crypto'
import {
    assistantLevel,
    prepareGrowupCycle,
    populateGrowupEvents,
    growupCommonTriggers,
    normalizeGrowupEventSchedule,
    prepareGrowupEventDay,
} from './growup-cycle.js'
import { cultivationScore, growupScoreVersion, recordGrowupRewardScores } from './growup-score.js'
import { permanentState } from './growup-permanent.js'
import { permanentRunGuid, sealPermanentInitial, applyPermanentJoin } from './growup-initial-perks.js'
import { growupEndingMatchesTrial } from './growup-ending.js'
import { refreshGrowupSkills } from './growup-skills.js'
import { changeGrowupAssistantBond, repairGrowupAssistantEffects, trainingBondGain } from './growup-assistant-bond.js'
import trainingBondPolicy from '../configs/growup-training-bond-local.json' with { type: 'json' }
import travelPolicy from '../configs/growup-travel-local.json' with { type: 'json' }
const travelOptionLimit = travelPolicy.normalOptionLimit
ensure(
    Number.isSafeInteger(travelOptionLimit) && travelOptionLimit > 0,
    'Invalid travel option limit',
    ErrorCode.GameConfig,
)
const ids = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
const pairs = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map((x) => x.split('#').map(Number))
export function trainingFailureRate(afterStamina) {
    // Current TrainingData.GetFailureResult, IL 06005866; float32 intermediates.
    if (afterStamina <= 0) return 10000
    const root = Math.fround(Math.sqrt(Math.fround(afterStamina / 50)))
    const factor = Math.fround(Math.pow(Math.min(Math.fround(afterStamina / 20), 1), 2))
    return 10000 - Math.min(10000, Math.trunc(Math.fround(10500 * Math.fround(root * factor))))
}
// Replace the snapshot as a unit. 10425 still needs the previous one
// after the live statuses and attributes have advanced.
function saveDayStart(g) {
    g.day_start_snapshot = {
        train_attrs: structuredClone(g.growup_train_attr),
        statuses: structuredClone(g.growup_status),
    }
}
function restChance(g) {
    ensure(
        Number.isSafeInteger(g.rest_interact_chance) &&
            g.rest_interact_chance >= 0 &&
            g.rest_interact_chance <= 0xffffffff,
        'Invalid cultivation rest budget',
        ErrorCode.GameConfig,
    )
    return g.rest_interact_chance
}
export class GrowupSystem {
    #endingCompletionProofs = new WeakMap()
    #eventSteps
    #eventOptions
    #stepOptions = new WeakMap()
    constructor(tables) {
        this.tables = tables
        this.trainingBondPolicy = trainingBondPolicy
        this.permanentEntries = new WeakMap()
        this.runSystems = new WeakMap()
    }
    config(id) {
        const row = this.tables.get('game_events_cul').find((x) => x.Id === id)
        ensure(row, 'Missing cultivation configuration', ErrorCode.GrowUpConfNoExist)
        return row
    }
    fresh(id) {
        const config = this.config(id)
        return {
            cur_stage: 0,
            cur_growup_stage: 0,
            cur_growup_trail_stage: 0,
            cur_starting_id: 0,
            cur_cost_expedition_count: 0,
            action_count: 0,
            growup_stamina: { stamina: config.defaultStamina, max_stamina: config.maxStamina },
            rest_interact_chance: 1,
            growup_mood: { mood_level: config.defaultMood },
            growup_train_attr: this.tables
                .get('game_events_cul_attr')
                .filter((x) => x.systemId === id)
                .map((x) => ({ attr_id: x.AttrId, attr_value: 0, cur_node: 0 })),
            growup_status: [],
            growup_trait: [],
            event_datas: [],
            trails: [],
            train_options: [],
            assist_chars: [],
            growup_train_exp: 0,
            select_effects: [],
            final_wins: [],
            select_trail_id: 0,
            skill_tree_data: { chains: [], unlocked_nodes: [] },
            outside_datas: [],
            outside_score: 0,
            end_data: { complete_end: [] },
            unlock_events: [],
            final_score: '0',
            evt_records: [],
            rest_interact_pending_id: 0,
            guid: '0',
            archive_guid: '0',
        }
    }
    ensure(entry, id) {
        const g = (entry.growup ??= this.fresh(id))
        this.permanentEntries.set(g, entry)
        this.runSystems.set(g, id)
        if (
            g.cur_starting_id &&
            g.cur_stage >= 1 &&
            g.cur_stage <= 3 &&
            g.cur_growup_trail_stage === g.cur_stage &&
            g.action_count === 0 &&
            entry.growupRuntime?.expeditionRemainingVersion === 1
        ) {
            const config = this.config(id),
                last = Array.from({ length: g.cur_stage }, (_, i) => config[`trainingDayNum${i + 1}`]).reduce(
                    (a, b) => a + b,
                    0,
                )
            if (g.cur_growup_stage === last + 1) {
                entry.growupRuntime.pendingDayRecovery = {
                    original_day: g.cur_growup_stage,
                    original_action_count: g.action_count,
                    basis: 'known-local-premature-examination-day-advance-no-clock-refund',
                }
                g.cur_growup_stage = last
                g.action_count = config.actionCount
            }
        }
        if (g.cond_round_data && Object.hasOwn(g.cond_round_data, 'event_step_count')) {
            entry.growupRuntime ??= {}
            entry.growupRuntime.eventStepsAtStart = Math.max(
                0,
                (g.cond_accum_data?.event_step_count ?? 0) - g.cond_round_data.event_step_count,
            )
            delete g.cond_round_data.event_step_count
        }
        if (entry.growupHistoryScoreVersion !== growupScoreVersion) {
            // Preserve already finalized scores; switching a LOCAL formula is
            // not evidence of a new run or entitlement to historical rewards.
            if (g.cur_stage === 4 && g.cur_growup_trail_stage === 4) {
                entry.growupRuntime ??= {}
                entry.growupRuntime.finalScoreVersion ??= entry.growupHistoryScoreVersion ?? 1
            }
            if (entry.growupHistoryScoreVersion === undefined || entry.growupHistoryScoreVersion === 1)
                entry.growupHistoryScoreVersion = growupScoreVersion
        }
        this.normalizeTrialSelection(g, id)
        if (g.cur_starting_id && entry.growupRuntime?.expeditionRemainingVersion !== 1) {
            const runtime = (entry.growupRuntime ??= {})
            const maximum = this.config(id).expeditionCount
            // Legacy server stored spent points. CBT3 TravalCount reads this
            // field directly as remaining points and uses >0 to enter travel.
            g.cur_cost_expedition_count =
                g.cur_stage > 3 || g.cur_growup_trail_stage === g.cur_stage
                    ? 0
                    : Math.max(0, maximum - Math.max(0, Math.min(maximum, g.cur_cost_expedition_count ?? 0)))
            runtime.expeditionRemainingVersion = 1
        }
        this.normalizeTrainingExperience(entry, id)
        // No unrecorded interaction budget is backfilled into an old live phase.
        if (g.rest_interact_chance === undefined) g.rest_interact_chance = g.cur_starting_id ? 0 : 1
        // Old saves omitted the step's choices. The current UI reads this
        // list, not the table's option field, to decide between choices/Next.
        for (const event of g.event_datas) {
            if (event.finish) continue
            const steps = this.eventSteps(event.event_id),
                current = g.cur_event_data?.event_id === event.event_id ? g.cur_event_data.cur_step : event.cur_step,
                step = current ? steps.find((row) => row.step === current) : steps.find((row) => row.isFirstStep === 1)
            if (step) this.setEventStep(event, step)
        }
        normalizeGrowupEventSchedule(this, entry)
        repairGrowupAssistantEffects(this, entry, g, id)
        refreshGrowupSkills(this, g, id)
        return g
    }
    eventSteps(eventId) {
        if (!this.#eventSteps) {
            this.#eventSteps = new Map()
            for (const row of this.tables.get('game_events_cul_eventstep')) {
                const steps = this.#eventSteps.get(row.systemId) ?? []
                steps.push(row)
                this.#eventSteps.set(row.systemId, steps)
            }
        }
        return this.#eventSteps.get(eventId) ?? []
    }
    eventOption(id) {
        this.#eventOptions ??= new Map(this.tables.get('game_events_cul_eventoption').map((row) => [row.optionId, row]))
        return this.#eventOptions.get(id)
    }
    setEventStep(event, step, randomInt) {
        let choices = this.#stepOptions.get(step)
        if (!choices) {
            choices = ids(step.option)
            this.#stepOptions.set(step, choices)
        }
        const limit = travelOptionLimit
        const saved = event.event_option_ids
        // ensure() also runs on login and on read-only snapshots. Preserve the
        // issued order, including a complete pre-migration list already shown.
        if (!randomInt && event.cur_step === step.step && Array.isArray(saved)) {
            if (saved.length === choices.length && saved.every((x, i) => x === choices[i])) return
            if (
                choices.length > limit &&
                saved.length === limit &&
                new Set(saved).size === limit &&
                saved.every((x) => choices.includes(x))
            )
                return
        }
        let offered = choices.slice()
        if (choices.length > limit) {
            const pool = choices.map((x) => this.eventOption(x))
            ensure(
                pool.every(Boolean) && new Set(choices).size === choices.length,
                'Invalid travel option table',
                ErrorCode.GameConfig,
            )
            if (pool.every((x) => x.buttonType === 0 && x.weight > 0)) {
                if (!randomInt) offered = choices.slice(0, limit)
                else {
                    offered = []
                    while (offered.length < limit) {
                        const choice = this.weighted(pool, 'weight', randomInt)
                        offered.push(choice.optionId)
                        pool.splice(pool.indexOf(choice), 1)
                    }
                }
            }
        }
        event.cur_step = step.step
        event.event_option_ids = offered
    }
    normalizeTrainingExperience(entry, id) {
        const g = entry.growup,
            runtime = entry.growupRuntime ?? {}
        if (runtime.trainingExpVersion === 2) return true
        if (runtime.trainingExpVersion === 1) {
            const rows = this.tables.get('game_events_cul_train').filter((row) => row.systemId === id)
            entry.growupRuntime = { ...runtime, trainingExpVersion: 2 }
            if (rows.length && rows.every((row) => row.addEXP === 0) && g.growup_train_exp > 0) {
                entry.growupRuntime.optionExperienceTotalMigration = {
                    original: g.growup_train_exp,
                    basis: 'current-training-addEXP-is-zero',
                }
                g.growup_train_exp = 0
            }
            return true
        }
        if (runtime.trainingExpVersion !== undefined) return false
        if (!g.cur_starting_id) {
            entry.growupRuntime = { ...runtime, trainingExpVersion: 2 }
            return true
        }
        const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
        if (!Array.isArray(g.train_options) || !uint(g.growup_train_exp)) return false
        if (new Set(g.train_options.map((r) => r.train_option_id)).size !== g.train_options.length) return false
        const converted = [],
            original = []
        let direct = 0,
            legacy = 0,
            directConsistent = true
        for (const option of g.train_options) {
            const rows = this.tables
                .get('game_events_cul_train')
                .filter((r) => r.systemId === id && r.trainOption === option.train_option_id)
                .sort((a, b) => a.trainLevel - b.trainLevel)
            if (
                !rows.length ||
                rows[0].needEXP !== 0 ||
                !uint(option.train_exp) ||
                !rows.some((r) => r.trainLevel === option.train_lv) ||
                !rows.every(
                    (r, index) =>
                        r.trainLevel === index + 1 &&
                        uint(r.needEXP) &&
                        (!index || r.needEXP >= rows[index - 1].needEXP),
                )
            )
                return false
            const levelFor = (total) => rows.filter((r) => r.needEXP <= total).at(-1)?.trainLevel,
                recovered =
                    option.train_exp +
                    rows
                        .filter((r) => r.trainLevel > 1 && r.trainLevel <= option.train_lv)
                        .reduce((n, r) => n + r.needEXP, 0)
            if (!uint(recovered)) return false
            direct += option.train_exp
            legacy += recovered
            directConsistent &&= levelFor(option.train_exp) === option.train_lv
            original.push({
                train_option_id: option.train_option_id,
                train_lv: option.train_lv,
                train_exp: option.train_exp,
            })
            converted.push({ option, recovered, levelFor })
        }
        // The independent total was always cumulative in the old server.
        // Reconcile against it, never guess historical thresholds or downgrade
        // unknown data merely because a version marker was absent.
        const cumulative = directConsistent && direct === g.growup_train_exp
        if (!cumulative && legacy !== g.growup_train_exp) return false
        g.train_options = converted.map(({ option, recovered, levelFor }) => {
            const total = cumulative ? option.train_exp : recovered
            return { ...option, train_exp: total, train_lv: levelFor(total) }
        })
        entry.growupRuntime = {
            ...runtime,
            trainingExpVersion: 1,
            ...(!cumulative ? { trainingExpMigration: { from: 'level-remainder', original } } : {}),
        }
        return this.normalizeTrainingExperience(entry, id)
    }
    normalizeTrialSelection(g, id) {
        if (!g.cur_starting_id || g.cur_stage < 1 || g.cur_stage > 3) return
        const candidates = ids(this.config(id)[`trial${g.cur_stage}`]).filter((trialId) => {
            const row = this.tables
                .get('game_events_cul_trial')
                .find((trial) => trial.systemId === id && trial.trialId === trialId)
            return row && growupTrialAvailable(g, row)
        })
        // CBT3 GetCurTrialID reads selectTrailId directly on the final day.
        // A previous phase's ID must not survive into the ending-selection page.
        // Zero means pending selection; preserve any valid explicit selection.
        if (!candidates.includes(g.select_trail_id)) g.select_trail_id = candidates.length === 1 ? candidates[0] : 0
    }
    condition(rule, g, expectedSystem) {
        return growupCondition(this, rule, g, expectedSystem)
    }
    weighted(rows, key, randomInt) {
        const choices = rows.filter((x) => Number.isSafeInteger(x[key]) && x[key] > 0)
        const total = choices.reduce((n, x) => n + x[key], 0)
        ensure(total > 0 && Number.isSafeInteger(total), 'Empty cultivation probability table', ErrorCode.GameConfig)
        let draw = randomInt(total)
        for (const row of choices) {
            draw -= row[key]
            if (draw < 0) return row
        }
        ensure(false, 'Invalid cultivation random draw')
    }
    effects(g, id, value, randomInt = secureRandomInt, depth = 0) {
        ensure(depth <= 32, 'Cultivation effect dependency cycle', ErrorCode.GameConfig)
        const config = this.config(id)
        for (const effectId of ids(value)) {
            const row = growupDefinitions(this.tables).effects.get(effectId)
            ensure(row, `Unknown cultivation effect ${effectId}`, ErrorCode.GameConfig)
            if (row.type === 1 || row.type === 2) {
                const n = Number(row.param)
                ensure(Number.isFinite(n), 'Invalid cultivation stamina effect', ErrorCode.GameConfig)
                if (row.type === 1 && n > 0) recoverGrowupStamina(this.tables, g, id, n)
                else
                    g.growup_stamina.stamina = Math.max(
                        0,
                        Math.min(
                            growupStaminaLimit(this.tables, g, id),
                            g.growup_stamina.stamina + (row.type === 1 ? n : -n),
                        ),
                    )
            } else if (row.type === 3) {
                for (const [attr, value, mode = 0] of pairs(row.param)) {
                    ensure(
                        [0, 1, 2, 3].includes(mode),
                        'Unknown cultivation attribute change source',
                        ErrorCode.GameConfig,
                    )
                    const target = g.growup_train_attr.find((x) => x.attr_id === attr)
                    ensure(target, 'Unknown cultivation attribute', ErrorCode.GameConfig)
                    const reward = growupAttributeReward(this.tables, g, id, mode, value)
                    target.attr_value = Math.max(0, Math.min(config.maxAttr, target.attr_value + reward))
                }
            } else if (row.type === 13) {
                for (const [assistantId, points] of pairs(row.param)) {
                    ensure(
                        growupDefinitions(this.tables).assistants.get(assistantId)?.systemId === id,
                        'Unknown cultivation assistant',
                        ErrorCode.GameConfig,
                    )
                    let assistant = g.assist_chars.find((x) => x.assist_char_id === assistantId)
                    if (!assistant)
                        g.assist_chars.push(
                            (assistant = { assist_char_id: assistantId, bond: 0, is_bond_train: false }),
                        )
                    changeGrowupAssistantBond(this, g, id, assistant, points)
                    applyPermanentJoin(this, this.permanentEntries.get(g), g, id, assistant)
                }
            } else if (row.type === 0) {
                continue
            } else if (row.type === 5 || row.type === 6) {
                ensure(!row.param, 'Parameterized cultivation mood effect is not implemented', ErrorCode.FunctionClosed)
                // Empty-param MoodLevel/MoodDown are one-step effects. This is a
                // compatibility inference recorded in growup-cbt3.md.
                const levels = this.tables
                    .get('game_events_cul_mood')
                    .filter((x) => x.systemId === id)
                    .map((x) => x.moodLevel)
                g.growup_mood.mood_level = Math.max(
                    Math.min(...levels),
                    Math.min(Math.max(...levels), g.growup_mood.mood_level + (row.type === 5 ? 1 : -1)),
                )
            } else if (row.type === 29) {
                for (const eventId of ids(row.param))
                    if (!g.unlock_events.includes(eventId)) g.unlock_events.push(eventId)
            } else if (row.type === 10) {
                for (const statusId of ids(row.param)) {
                    const status = growupStatus(this.tables, statusId, id)
                    ensure(status, 'Unknown cultivation status', ErrorCode.GameConfig)
                    grantGrowupStatus(g, status, this.permanentEntries.get(g))
                }
            } else if (row.type === 32 || row.type === 33) {
                const [amount, source = 0] = row.param.split('#').map(Number)
                if (row.type === 32) gainGrowupMoney(this, g, id, amount, source)
                else spendGrowupMoney(this, g, id, amount, 2, 0)
            } else if (row.type === 34) {
                addGrowupStageDebt(this, g, id, row.param)
            } else if (row.type === 53) {
                const amount = Number(row.param)
                ensure(
                    Number.isSafeInteger(amount) && amount >= 0,
                    'Invalid maximum stamina effect',
                    ErrorCode.GameConfig,
                )
                g.growup_stamina.max_stamina = growupStaminaLimit(this.tables, g, id) + amount
                delete g.max_stamina_add
            } else if (row.type === 39) {
                const entry = this.permanentEntries.get(g)
                ensure(entry, 'Cultivation shop owner is unavailable', ErrorCode.GameConfig)
                const types = (entry.growupRuntime.shopUnlockedTypes ??= [1])
                for (const value of ids(row.param)) {
                    ensure(
                        this.tables.get('game_events_cul_goodstype').some((r) => r.systemId === id && r.id === value),
                        'Cultivation shop subtype is unavailable',
                        ErrorCode.GameConfig,
                    )
                    if (!types.includes(value)) types.push(value)
                }
            } else if (row.type === 41) {
                for (const eventId of ids(row.param)) offerGrowupEvent(this, g, id, eventId)
            } else if (row.type === 47 || row.type === 48) {
                const entry = this.permanentEntries.get(g),
                    [subtype, amount] = row.param.split('#').map(Number)
                ensure(
                    entry &&
                        Number.isSafeInteger(amount) &&
                        amount >= 0 &&
                        this.tables.get('game_events_cul_goodstype').some((r) => r.systemId === id && r.id === subtype),
                    'Cultivation shop limit effect is unavailable',
                    ErrorCode.GameConfig,
                )
                const additions = (entry.growupRuntime.shopLimitAdd ??= {}),
                    target = (additions[subtype] ??= { daily: 0, total: 0 }),
                    field = row.type === 47 ? 'total' : 'daily'
                target[field] += amount
                // The authored successful wanted branches increase the voucher
                // allowance. Initial/permanent allowance grants are not hunts.
                if (
                    row.type === 47 &&
                    g.cur_event_data &&
                    this.tables
                        .get('game_events_cul_event_wanted')
                        .some((r) => r.systemid === id && ids(r.eventid).includes(g.cur_event_data.event_id))
                )
                    advanceGrowupStatusCounts(this.tables, g, id, 'wanted')
            } else if (row.type === 49) {
                const [option, amount] = row.param.split('#').map(Number)
                addGrowupTrainingExperience(this.tables, g, id, option, amount, { countGlobal: false })
            } else if (row.type === 43) {
                const [key, minimum, maximum] = row.param.split('#').map(Number)
                ensure(
                    growupDefinitions(this.tables).values.some((r) => r.systemId === id && r.id === key) &&
                        [minimum, maximum].every(Number.isSafeInteger) &&
                        minimum >= 0 &&
                        maximum >= minimum,
                    'Invalid cultivation random variable',
                    ErrorCode.GameConfig,
                )
                g.rand_info ??= []
                let variable = g.rand_info.find((r) => r.id === key)
                if (!variable) g.rand_info.push((variable = { id: key, value: 0 }))
                const added = minimum + randomInt(maximum - minimum + 1)
                ensure(
                    Number.isSafeInteger(variable.value + added) && variable.value + added <= 0xffffffff,
                    'Cultivation random accumulator overflow',
                    ErrorCode.GameConfig,
                )
                // GrowupEventType.GrowupRandomAdd and the three authored
                // wanted checks accumulate successes into the same variable.
                variable.value += added
            } else if (row.type === 50) {
                const target = this.weighted(
                    pairs(row.param).map(([target, weight]) => ({ target, weight })),
                    'weight',
                    randomInt,
                )
                this.effects(g, id, String(target.target), randomInt, depth + 1)
            } else
                ensure(
                    false,
                    `Cultivation effect ${effectId} type ${row.type} is not implemented`,
                    ErrorCode.FunctionClosed,
                )
        }
    }
    populateEvents(g, id, randomInt = secureRandomInt) {
        populateGrowupEvents(this, g, id, randomInt)
    }
    prepare(entry, id, randomInt) {
        const g = this.ensure(entry, id)
        if (!g.cur_starting_id || g.cur_stage > 3) return
        const runtime = (entry.growupRuntime ??= {})
        if (runtime.eventsDay === undefined) {
            // Recover guaranteed day unlocks only; never reroll historical rare events.
            for (let day = 1; day <= g.cur_growup_stage; day++)
                growupCommonTriggers(this, g, id, { kind: 2, variant: 2, result: 1, detail: day }, (max) => max - 1)
            runtime.eventsDay = g.cur_growup_stage
        }
        prepareGrowupCycle(this, entry, id, randomInt)
        prepareGrowupEventDay(this, entry, id, randomInt)
    }
    afterAction(entry, id, dayChanged, randomInt) {
        const g = entry.growup,
            runtime = (entry.growupRuntime ??= {})
        // On an examination day the third action closes the day's panel but
        // the official date/clocks stay put until the examination is accepted.
        if (g.cur_growup_trail_stage === g.cur_stage) {
            if (dayChanged) saveDayStart(g)
            return
        }
        if (dayChanged && runtime.eventsDay !== g.cur_growup_stage) {
            for (const event of g.event_datas) event.duration = Math.max(0, event.duration - 1)
            advanceGrowupStatusCounts(this.tables, g, id, 'day')
            // Whole-run (999) statuses also accumulate elapsed days.
            for (const status of g.growup_status) if (status.cur_duration_time > 0) status.cur_duration_time--
            g.growup_status = g.growup_status.filter((x) => retainGrowupStatusAfterDay(this.tables, x, id, entry))
            growupCommonTriggers(this, g, id, { kind: 2, variant: 2, result: 1, detail: g.cur_growup_stage }, randomInt)
            runtime.eventsDay = g.cur_growup_stage
        }
        prepareGrowupCycle(this, entry, id, randomInt)
        prepareGrowupEventDay(this, entry, id, randomInt)
        if (dayChanged) saveDayStart(g)
    }
    start(entry, id, request, accountId, randomInt = secureRandomInt) {
        const old = this.ensure(entry, id)
        const starting = growupStarting(this.tables, id, request.starting_id, request.starting_difficult_lv ?? 0)
        ensure(starting && this.condition(starting.condition, old), 'Cultivation starting scenario is locked')
        const requested = request.select_assist_char_ids ?? []
        const initial = ids(starting.initialCharacter)
        const chosen = requested.filter((x) => !initial.includes(x))
        ensure(
            new Set(requested).size === requested.length && chosen.length <= starting.exCharAmonut,
            'Invalid cultivation assist selection',
        )
        ensure(
            chosen.every(
                (x) =>
                    growupDefinitions(this.tables).assistants.get(x)?.systemId === id &&
                    !ids(starting.lockCharacter).includes(x) &&
                    !ids(starting.initialCharacter).includes(x),
            ),
            'Cultivation assist is unavailable',
        )
        if (old.cur_starting_id) {
            ensure(
                old.cur_starting_id === starting.startingId &&
                    (old.cur_starting_difficult_lv ?? 0) === starting.difficult,
                'Cultivation run already started with a different opening or difficulty',
                ErrorCode.ActivityGrowUpInvalidParam,
            )
            return old
        }
        const ledger = permanentState(this, entry, id, accountId)
        ensure(
            chosen.every((x) => ledger?.unlocked.includes(x)),
            'Cultivation assistant is not permanently unlocked',
            ErrorCode.ActivityGrowUpExcultivationCondLimit,
        )
        const g = this.fresh(id)
        g.final_wins = old.final_wins
        g.end_data = old.end_data
        g.outside_datas = old.outside_datas
        g.outside_score = old.outside_score
        g.cur_starting_id = starting.startingId
        g.cur_starting_difficult_lv = starting.difficult
        g.cond_accum_data = structuredClone(old.cond_accum_data ?? {})
        g.cond_round_data = {}
        g.rand_info = growupDefinitions(this.tables)
            .values.filter((row) => row.systemId === id)
            .map((row) => ({ id: row.id, value: row.defaultvalue }))
        g.cur_stage = 1
        g.cur_growup_stage = 1
        g.guid = permanentRunGuid(entry, accountId)
        g.assist_chars = [...ids(starting.initialCharacter), ...chosen].map((assist_char_id) => ({
            assist_char_id,
            bond: 0,
            is_bond_train: false,
        }))
        g.train_options = [
            ...new Set(
                this.tables
                    .get('game_events_cul_train')
                    .filter((x) => x.systemId === id)
                    .map((x) => x.trainOption),
            ),
        ].map((train_option_id) => ({ train_option_id, train_lv: 1, train_exp: 0, assist_char_ids: [] }))
        entry.growup = g
        delete entry.growupShop
        entry.growupRuntime = {
            expeditionRemainingVersion: 1,
            eventStepsAtStart: g.cond_accum_data.event_step_count ?? 0,
            trainingExpVersion: 2,
            eventScheduleVersion: 1,
            eventsPreparedDay: 1,
        }
        this.permanentEntries.set(g, entry)
        this.runSystems.set(g, id)
        initializeGrowupFinance(this, entry, id)
        this.effects(g, id, starting.effect, randomInt)
        sealPermanentInitial(this, entry, id, accountId)
        // Current StateMain enters travel from this budget, not merely from
        // event-list presence. The first day's travel opens after settlement.
        g.cur_cost_expedition_count = 0
        this.prepare(entry, id, randomInt)
        saveDayStart(g)
        return g
    }
    requireRun(entry, id) {
        const g = this.ensure(entry, id)
        ensure(g.cur_starting_id > 0, 'Cultivation run has not started')
        ensure(g.cur_growup_trail_stage !== g.cur_stage, 'Complete the configured cultivation trial first')
        ensure(
            !g.rest_interact_pending_id && !g.cur_event_data?.event_id,
            'Finish the current cultivation interaction first',
        )
        return g
    }
    finish(g, id, trial) {
        const difficulty = g.cur_starting_difficult_lv ?? 0
        const ending = this.tables
            .get('game_events_cul_end')
            .find(
                (x) =>
                    x.systemId === id &&
                    x.endingId === trial.ending &&
                    growupEndingMatchesTrial(this.tables, x, trial, difficulty),
            )
        ensure(ending, 'Cultivation ending configuration unavailable', ErrorCode.CultInvalidEndId)
        ensure(
            this.condition(ending.condition, g),
            'Cultivation ending conditions not met',
            ErrorCode.CultEndNotComplete,
        )
        ensure(
            [1, 2, 3].every((phase) => {
                const result = g.trails[phase - 1],
                    row = this.tables
                        .get('game_events_cul_trial')
                        .find((x) => x.systemId === id && x.trialId === result?.trail_id)
                return row?.phase === phase && row.difficult === difficulty && result.star > 0
            }),
            'Cultivation examinations are incomplete',
        )
        const completedBefore = [...new Set(g.end_data.complete_end.map((record) => record.id))]
        // User-approved table-band LOCAL inference, not a recovered backend
        // formula. Never add intermediate star scores or rewrite prior results.
        const score = cultivationScore(this, id, { attrs: g.growup_train_attr, chrs: g.assist_chars, trails: g.trails })
        g.final_score = String(score.total)
        const owner = this.permanentEntries.get(g)
        if (owner) {
            ;(owner.growupRuntime ??= {}).finalScoreVersion = score.version
            recordGrowupRewardScores(this.tables, owner, id, score.total)
        }
        const credit = growupFinanceState(this, g, id),
            snapshot = {
                id: ending.endingId,
                top_rating: g.final_score,
                chrs: structuredClone(g.assist_chars),
                attrs: structuredClone(g.growup_train_attr),
                trails: structuredClone(g.trails),
                starting_ids: [g.cur_starting_id],
                ...(credit ? { credit_card: structuredClone(credit) } : {}),
            }
        const book = g.end_data.complete_end,
            old = book.find((x) => x.id === ending.endingId)
        if (!old) book.push(snapshot)
        else {
            const starts = [...new Set([...(old.starting_ids ?? []), g.cur_starting_id])]
            if (BigInt(snapshot.top_rating) > BigInt(old.top_rating)) Object.assign(old, snapshot)
            old.starting_ids = starts
        }
        let win = g.final_wins.find((x) => x.starting_id === g.cur_starting_id)
        if (!win)
            g.final_wins.push((win = { starting_id: g.cur_starting_id, score: '0', assist_chars: [], finish_ends: [] }))
        if (BigInt(g.final_score) > BigInt(win.score)) {
            win.score = g.final_score
            win.assist_chars = structuredClone(g.assist_chars)
        }
        win.finish_ends = [...new Set([...win.finish_ends, ending.endingId])]
        g.cur_stage = 4
        g.cur_growup_trail_stage = 4 // RuntimeData.PlayDone checks this field.
        g.action_count = 0
        // Seal the final trial's attribute unlocks before any archive or
        // presentation read can observe a partially refreshed result.
        refreshGrowupSkills(this, g, id)
        this.#endingCompletionProofs.set(snapshot, {
            systemId: id,
            runGuid: String(g.guid),
            endingId: ending.endingId,
            completedBefore,
            run: g,
            content: JSON.stringify(snapshot),
        })
        return snapshot
    }
    endingCompletionProof(snapshot, run) {
        const proof = this.#endingCompletionProofs.get(snapshot)
        if (!proof || proof.run !== run || proof.content !== JSON.stringify(snapshot)) return undefined
        const { content, run: sourceRun, ...identity } = proof
        return structuredClone(identity)
    }
    advance(g, id) {
        const config = this.config(id)
        g.action_count++
        if (g.action_count < config.actionCount) return false
        const last = Array.from({ length: g.cur_stage }, (_, i) => config[`trainingDayNum${i + 1}`]).reduce(
            (n, x) => n + x,
            0,
        )
        if (g.cur_growup_stage >= last) {
            g.cur_growup_trail_stage = g.cur_stage
            g.cur_cost_expedition_count = 0
            this.normalizeTrialSelection(g, id)
        } else {
            g.action_count = 0
            g.cur_growup_stage++
            g.cur_cost_expedition_count = config.expeditionCount
        }
        return true
    }
    completeTrialDay(entry, id, randomInt) {
        const g = entry.growup,
            config = this.config(id)
        // Both 9613 and 9617 reach this point only after the first accepted
        // non-final success. Unspent interaction chances carry across phases.
        const left = restChance(g)
        ensure(left < 0xffffffff, 'Cultivation rest budget overflow', ErrorCode.GameConfig)
        g.rest_interact_chance = left + 1
        g.cur_stage++
        g.cur_growup_stage =
            Array.from({ length: g.cur_stage - 1 }, (_, i) => config[`trainingDayNum${i + 1}`]).reduce(
                (a, b) => a + b,
                0,
            ) + 1
        g.action_count = 0
        g.cur_cost_expedition_count = config.expeditionCount
        g.is_touch_head = 0
        this.afterAction(entry, id, true, randomInt)
    }
    train(entry, id, optionId, randomInt) {
        const g = this.requireRun(entry, id)
        ensure(
            entry.growupRuntime?.trainingExpVersion === 2,
            'Saved training experience cannot be safely reconciled',
            ErrorCode.FunctionClosed,
        )
        const config = this.config(id),
            option = g.train_options.find((x) => x.train_option_id === optionId)
        ensure(option, 'Unknown cultivation training option')
        const row = this.tables
            .get('game_events_cul_train')
            .find((x) => x.systemId === id && x.trainOption === optionId && x.trainLevel === option.train_lv)
        ensure(row, 'Missing cultivation training level', ErrorCode.GameConfig)
        this.prepare(entry, id, randomInt)
        spendGrowupMoney(this, g, id, growupTrainingPrice(this, g, id, row.cost), 1, optionId)
        const assigned = option.assist_char_ids.map((x) => g.assist_chars.find((a) => a.assist_char_id === x))
        ensure(assigned.every(Boolean), 'Cultivation training assistant is unavailable')
        let assistModifier = 10000,
            bondModifier = 10000n,
            staminaModifier = 10000,
            staminaAddition = 0,
            failureModifier = 10000,
            moodBoost = 0
        const additions = new Map(),
            bondBonuses = new Map()
        for (const assistant of assigned) {
            const data = assistantLevel(this, assistant)
            if (data.assistTrainModifier > 0) {
                assistModifier += data.assistTrainModifier
                if (assistant.is_bond_train) bondModifier = (bondModifier * BigInt(data.bondTrainModifier)) / 10000n
            }
            if (data.assistTrainAdd) {
                const [attr, amount] = String(data.assistTrainAdd).split('|').map(Number)
                if (amount !== undefined) additions.set(attr, (additions.get(attr) ?? 0) + amount)
            }
            staminaModifier += data.assistStaminacost > 0 ? data.assistStaminacost - 10000 : 0
            moodBoost += data.assistmoodModifieradd
        }
        const statusModifiers = new Map(g.growup_train_attr.map((x) => [x.attr_id, 10000]))
        for (const status of g.growup_status) {
            const source = growupStatus(this.tables, status.status_id, id)
            ensure(source, 'Unknown cultivation status', ErrorCode.GameConfig)
            for (const effectId of ids(source.effect)) {
                const effect = growupEffects(this.tables).get(effectId)
                ensure(effect, 'Cultivation status training effect missing', ErrorCode.GameConfig)
                if (effect.type === 15)
                    for (const [attr, bonus] of pairs(effect.param))
                        statusModifiers.set(attr, (statusModifiers.get(attr) ?? 10000) + bonus)
                // Travel rewards, recovery and exam rewards have independent
                // contexts. Current ScenarioEffect.Excute does not apply these
                // types to the ordinary training attribute preview/result.
                else if ([26, 27, 28].includes(effect.type)) continue
                else if (effect.type === 23) failureModifier += Number(effect.param) - 10000
                // Current ModifyStaminaMul composes each factor, truncating
                // after it; two discounts must not become their sum.
                else if (effect.type === 24)
                    staminaModifier = Math.trunc((staminaModifier * Number(effect.param)) / 10000)
                else if ([59, 60, 62].includes(effect.type)) {
                    for (const attr of statusModifiers.keys())
                        statusModifiers.set(attr, statusModifiers.get(attr) + growupCountModifier(effect, status))
                } else if (effect.type === 63)
                    staminaModifier = Math.trunc(
                        (staminaModifier * Math.max(0, 10000 - growupCountModifier(effect, status))) / 10000,
                    )
                else if (effect.type === 25) {
                    const [target, bonus] = effect.param.split('#').map(Number)
                    ensure(
                        Number.isSafeInteger(target) && target >= 0 && Number.isSafeInteger(bonus),
                        'Invalid cultivation bond modifier',
                        ErrorCode.ActivityInvalidGrowUpConf,
                    )
                    const key = this.trainingBondPolicy.targetedBondModifiers ? target : 0
                    bondBonuses.set(key, (bondBonuses.get(key) ?? 0) + bonus)
                } else if (effect.type === 1 || effect.type === 2)
                    staminaAddition += Number(effect.param) * (effect.type === 1 ? 1 : -1)
                else if (effect.type === 3)
                    for (const [attr, amount] of pairs(effect.param))
                        additions.set(attr, (additions.get(attr) ?? 0) + amount)
                else if (![16, 36, 37, 38, 45, 46, 48, 56, 57, 58, 61, 64].includes(effect.type)) {
                    const unknown = (entry.growupRuntime.unimplementedStatusTypes ??= [])
                    if (!unknown.includes(effect.type)) {
                        unknown.push(effect.type)
                        console.warn(`Cultivation status effect ${effect.type} is not applied to training`)
                    }
                }
            }
        }
        const remaining =
            g.growup_stamina.stamina +
            Math.trunc(((-row.costStamina + staminaAddition) * Math.max(0, staminaModifier)) / 10000)
        // Current GetFailureResult returns before TrainValue.ComputeResult
        // when stamina is exhausted; status modifiers cannot bypass that gate.
        const failure =
            remaining <= 0
                ? 10000
                : Math.min(10000, Math.max(0, Math.trunc((trainingFailureRate(remaining) * failureModifier) / 10000)))
        // ModuleRaisingResult.OnTrainResult subtracts one before indexing
        // fail/success/bond artwork. The wire values are 1/2/3, not 0/1/2.
        const result = randomInt(10000) < failure ? 1 : assigned.some((x) => x.is_bond_train) ? 3 : 2
        const mood = this.tables
            .get('game_events_cul_mood')
            .find((x) => x.systemId === id && x.moodLevel === g.growup_mood.mood_level)
        ensure(mood, 'Unknown cultivation mood', ErrorCode.GameConfig)
        // MoodModifier.Apply scales the mood itself, then truncates the
        // multiplier before TrainValue applies it to each attribute.
        const moodRate = (BigInt(mood.moodModifier) * BigInt(10000 + moodBoost)) / 10000n
        const modifier =
            result === 1 ? config.failModifier : result === 3 ? config.greatSuccessModifier : config.successModifier
        const changes = []
        for (const [attr, value] of pairs(row.addTrainAttr)) {
            const target = g.growup_train_attr.find((x) => x.attr_id === attr)
            ensure(target, 'Unknown cultivation training attribute', ErrorCode.GameConfig)
            let amount = BigInt(value + (additions.get(attr) ?? 0)) * 10000n
            amount = (amount * BigInt(modifier)) / 10000n
            amount = (amount * BigInt(statusModifiers.get(attr))) / 10000n
            amount = (amount * moodRate) / 10000n
            amount = (amount * BigInt(assistModifier)) / 10000n
            amount = (amount * bondModifier) / 10000n
            const before = target.attr_value
            target.attr_value = Math.min(config.maxAttr, before + Number(amount / 10000n))
            changes.push({ attr_id: attr, attr_value: target.attr_value - before })
        }
        addGrowupCounter(g, 'train_count', 1, optionId)
        addGrowupCounter(g, 'train_stamina', Math.max(0, g.growup_stamina.stamina - Math.max(0, remaining)))
        g.growup_stamina.stamina = Math.max(0, remaining)
        addGrowupTrainingExperience(this.tables, g, id, optionId, row.addEXP)
        advanceGrowupStatusCounts(this.tables, g, id, 'training')
        for (const assistant of assigned) {
            const points = trainingBondGain(this, row, assistant.assist_char_id, bondBonuses, randomInt)
            changeGrowupAssistantBond(this, g, id, assistant, points)
        }
        // Use only statuses that affected this training. New statuses awarded
        // by its completion triggers belong to the following action.
        consumeGrowupTrainingCharges(this.tables, g, id, entry)
        growupCommonTriggers(this, g, id, { kind: 1, variant: optionId, result, detail: 0 }, randomInt)
        const dayChanged = this.advance(g, id)
        this.afterAction(entry, id, dayChanged, randomInt)
        return { result, changes, dayChanged, failure }
    }
    rest(entry, id, randomInt) {
        const g = this.requireRun(entry, id)
        this.prepare(entry, id, randomInt)
        const left = restChance(g)
        const row = this.weighted(
            this.tables.get('game_events_cul_rest').filter((x) => x.systemId === id && (x.type !== 3 || left > 0)),
            'weight',
            randomInt,
        )
        if (row.type === 3) {
            g.rest_interact_pending_id = row.rest
            g.rest_interact_chance--
            entry.growupRuntime = { ...entry.growupRuntime, pendingRestRewardId: row.rest }
        } else this.applyRestReward(entry, id, row, randomInt)
        const dayChanged = row.type !== 3 && this.advance(g, id)
        if (row.type !== 3) this.afterAction(entry, id, dayChanged, randomInt)
        return { row, dayChanged }
    }
    applyRestReward(entry, id, row, randomInt) {
        const g = entry.growup
        recoverGrowupStamina(this.tables, g, id, row.addStamina)
        if (row.earn) {
            let amount = row.earn
            for (const { effect } of growupActiveEffects(this.tables, g, id))
                if (effect.type === 56) {
                    const [restId, value] = effect.param.split('#').map(Number)
                    if (restId === row.rest) amount = value
                }
            gainGrowupMoney(this, g, id, amount, 4) // ACTIVITY_MONEY_REST, not TRAIN.
        }
        addGrowupCounter(g, 'rest_count')
        this.effects(g, id, row.effect, randomInt)
        advanceGrowupStatusCounts(this.tables, g, id, 'rest')
        growupCommonTriggers(this, g, id, { kind: 2, variant: 1, result: 0, detail: 0 }, randomInt)
    }
    completeRestReward(entry, id, restId, randomInt) {
        const pending = entry.growupRuntime?.pendingRestRewardId
        // Old pending interactions received their recovery at10412 already.
        if (pending === undefined) return
        ensure(pending === restId, 'Cultivation rest reward identity is damaged', ErrorCode.GameConfig)
        const row = this.tables
            .get('game_events_cul_rest')
            .find((x) => x.systemId === id && x.rest === restId && x.type === 3)
        ensure(row, 'Cultivation rest reward configuration is missing', ErrorCode.GameConfig)
        this.applyRestReward(entry, id, row, randomInt)
        const runtime = { ...entry.growupRuntime }
        delete runtime.pendingRestRewardId
        entry.growupRuntime = runtime
    }
    eventInfo(g, id) {
        return g.cur_event_data
            ? { ...g.cur_event_data, activity_id: id }
            : { activity_id: id, event_id: 0, cur_step: 0, event_option_infos: [] }
    }
    endQuery(g, id) {
        return {
            activity_id: id,
            end_data: g.end_data.complete_end.map((x) => ({
                id: x.id,
                state: 1,
                history_top_rating: x.top_rating,
                chrs: x.chrs,
                attrs: x.attrs,
                trails: x.trails,
                starting_ids: x.starting_ids,
                ...(x.credit_card ? { credit_card: structuredClone(x.credit_card) } : {}),
            })),
        }
    }
    selectEvent(entry, id, request, randomInt) {
        const g = this.ensure(entry, id),
            config = this.config(id)
        ensure(
            g.cur_starting_id > 0 && !g.rest_interact_pending_id && g.cur_growup_trail_stage !== g.cur_stage,
            'Cultivation event is unavailable in current phase',
            ErrorCode.ActivityGrowUpInvalidStage,
        )
        const event = g.event_datas.find((x) => x.event_id === request.event_id)
        ensure(event, 'Cultivation event was not offered', ErrorCode.ActivityGrowUpInvalidEvent)
        const steps = this.eventSteps(request.event_id)
        const responseActivity = request.activity_id ?? id
        if (event.finish) {
            const terminal = steps.find((step) => step.step === event.cur_step),
                receipt = g.evt_records.find((row) => row.id === event.event_id)
            // Current StateTravelReady can retry its zero-option callback
            // after the last authored no-option step already completed. Do
            // not reopen it, reapply effects or acknowledge another selection.
            ensure(
                (request.optional_id ?? 0) === 0 &&
                    !g.cur_event_data?.event_id &&
                    terminal &&
                    !terminal.option &&
                    terminal.nextStep <= 0 &&
                    Number.isSafeInteger(receipt?.complete_cnt) &&
                    receipt.complete_cnt > 0,
                'Cultivation event was not offered',
                ErrorCode.ActivityGrowUpInvalidEvent,
            )
            return {
                activity_id: responseActivity,
                event_id: event.event_id,
                optional_id: 0,
                is_identify_success: false,
            }
        }
        if (!g.cur_event_data?.event_id) {
            ensure(
                g.cur_cost_expedition_count > 0,
                'No cultivation expedition points remain',
                ErrorCode.ActivityGrowUpExpedMax,
            )
            const first = steps.find((x) => x.isFirstStep === 1)
            ensure(first, 'Missing cultivation event first step', ErrorCode.ActivityGrowUpInvalidEvent)
            // Current ModuleTravelPanel submits the first entrance option
            // directly; a separate zero-option handshake is not required.
            if (request.optional_id)
                ensure(
                    event.cur_step === first.step && event.event_option_ids.includes(request.optional_id),
                    'Option does not belong to current cultivation step',
                    ErrorCode.ActivityGrowUpInvalidOption,
                )
            g.cur_event_data = {
                activity_id: responseActivity,
                event_id: event.event_id,
                cur_step: first.step,
                event_option_infos: [],
            }
            this.setEventStep(event, first)
            if (!request.optional_id)
                return {
                    activity_id: responseActivity,
                    event_id: event.event_id,
                    optional_id: 0,
                    is_identify_success: false,
                }
        }
        ensure(
            g.cur_event_data.event_id === event.event_id,
            'Another cultivation event is active',
            ErrorCode.ActivityGrowUpInvalidEvent,
        )
        const step = steps.find((x) => x.step === g.cur_event_data.cur_step)
        ensure(step, 'Missing cultivation event step', ErrorCode.ActivityGrowUpInvalidEvent)
        let next = step.nextStep
        let identified = false
        let checkResult
        const selected = request.optional_id ?? 0
        ensure(
            selected || !step.option,
            'Select an offered cultivation event option',
            ErrorCode.ActivityGrowUpInvalidOption,
        )
        if (selected) {
            ensure(
                event.event_option_ids.includes(selected),
                'Option does not belong to current cultivation step',
                ErrorCode.ActivityGrowUpInvalidOption,
            )
            const option = this.eventOption(selected)
            ensure(option, 'Cultivation event option configuration is missing', ErrorCode.ActivityInvalidGrowUpConf)
            // ModuleTravelPanel handles the entrance's leave button locally.
            // It is not a zero-cost path to a completed event.
            ensure(
                !(step.isFirstStep === 1 && option.buttonType === 2 && option.nextStep < 0),
                'The travel exit is not a selectable event branch',
                ErrorCode.ActivityGrowUpInvalidOption,
            )
            ensure(
                this.condition(option.unlockCondition, g),
                'Cultivation event option is locked',
                ErrorCode.ActivityGrowUpCondLimit,
            )
            ensure(
                option.costPoints <= g.cur_cost_expedition_count,
                'No cultivation expedition points remain',
                ErrorCode.ActivityGrowUpExpedMax,
            )
            let attrBonus = 0
            if (option.checkType) {
                const attr = g.growup_train_attr.find((x) => x.attr_id === option.checkType)
                ensure(attr, 'Unknown cultivation check attribute', ErrorCode.GameConfig)
                const rank = this.tables
                    .get('game_events_cul_attrRate')
                    .filter((x) => x.eventid === id && attr.attr_value >= x.needAttr)
                    .sort((a, b) => b.needAttr - a.needAttr)[0]
                ensure(
                    rank && Number.isSafeInteger(rank.ACBonus),
                    'Cultivation check rank is unavailable',
                    ErrorCode.GameConfig,
                )
                attrBonus = rank.ACBonus
            }
            // Current ModuleTravelCheckResult/ScenarioEffect.GetDiceValue:
            // each active status contributes only a positive aggregate bonus.
            let traitBonus = 0
            for (const status of g.growup_status) {
                const definition = growupStatus(this.tables, status.status_id, id)
                ensure(definition, 'Cultivation check status is unavailable', ErrorCode.GameConfig)
                if (definition.charge ? status.cur_enable_time >= definition.charge : status.cur_duration_time <= 0)
                    continue
                let bonus = 0
                for (const effectId of ids(definition.effect)) {
                    const effect = growupEffects(this.tables).get(effectId)
                    ensure(effect, 'Cultivation check effect is unavailable', ErrorCode.GameConfig)
                    if (![16, 17, 61].includes(effect.type)) continue
                    const value = Number(String(effect.param).split('|')[0].split('#')[0])
                    ensure(Number.isSafeInteger(value), 'Cultivation dice bonus is malformed', ErrorCode.GameConfig)
                    bonus +=
                        effect.type === 16
                            ? value
                            : effect.type === 17
                              ? -value
                              : Number((BigInt(status.cur_count ?? 0) * BigInt(value)) / 10000n)
                }
                traitBonus += Math.max(0, bonus)
            }
            ensure(
                Number.isSafeInteger(config.diceamount) && config.diceamount > 0 && config.diceamount <= 32,
                'Cultivation dice count is unavailable',
                ErrorCode.GameConfig,
            )
            const roll = Array.from({ length: config.diceamount }, () => randomInt(6) + 1).reduce(
                    (sum, value) => sum + value,
                    0,
                ),
                totalBonus = attrBonus + traitBonus,
                total = roll + totalBonus
            identified = !option.checkType || total >= option.checkDifficulty
            checkResult = {
                roll,
                attrBonus,
                traitBonus,
                totalBonus,
                total,
                optionId: selected,
                difficulty: option.checkDifficulty,
                success: identified,
            }
            g.last_check_result = { ...checkResult }
            this.effects(g, id, identified ? option.effect : option.effectFail, randomInt)
            g.cur_cost_expedition_count -= option.costPoints
            next = identified ? option.nextStep : option.nextStepFail
            g.cur_event_data.event_option_infos.push({
                optional_id: option.optionId,
                is_identify_success: identified,
                check_result: { ...checkResult },
            })
        } else ensure(!step.option, 'Select an offered cultivation event option')
        if (next > 0) {
            const target = steps.find((x) => x.step === next)
            ensure(target, 'Missing cultivation event next step', ErrorCode.ActivityGrowUpInvalidEvent)
            this.setEventStep(event, target, randomInt ?? secureRandomInt)
            g.cur_event_data.cur_step = next
        } else this.finishEvent(g, event)
        return {
            activity_id: responseActivity,
            event_id: event.event_id,
            // The client matches response to its original callback. Keep the
            // internally selected option in event_option_infos, not this ID.
            optional_id: request.optional_id ?? 0,
            is_identify_success: identified,
            ...(checkResult ? { check_result: checkResult } : {}),
        }
    }
    finishEvent(g, event) {
        // Both activities advance 80015 with evt_records at the terminal
        // callback. Intermediate choices and 10427 do not complete a visit.
        addGrowupCounter(g, 'event_step_count')
        event.finish = true
        const record = g.evt_records.find((x) => x.id === event.event_id)
        if (record) record.complete_cnt++
        else g.evt_records.push({ id: event.event_id, complete_cnt: 1 })
        delete g.cur_event_data
    }
}
