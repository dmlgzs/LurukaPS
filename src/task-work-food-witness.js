import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { deliveryKey } from './task-delivery.js'
import { guidedConditionValue, guidedWorkFoodRule } from './guided-conditions.js'
import { workFraction, workCompare, workSerialize, workAdd } from './production-work-fractions.js'
import { readDraftField } from './dirty-rows.js'

const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const list = (value) => (value == null ? [] : Array.isArray(value) ? value : [value])
const canonical = (value) =>
    JSON.stringify(value, function (_, entry) {
        return object(entry)
            ? Object.fromEntries(
                  Object.keys(entry)
                      .sort()
                      .map((key) => [key, entry[key]]),
              )
            : entry
    })
const fingerprint = (condition, rule) =>
    createHash('sha256')
        .update(canonical({ condition, guided: rule.definition, target: rule.target }))
        .digest('hex')
const frozenRules = new WeakMap()
function ruleOf(condition) {
    if (condition?.conditionId !== 2518) return null
    if (frozenRules.has(condition)) return frozenRules.get(condition)
    const id = condition.__type_TaskConditionBaseData?.__type_TaskCondGuidedAchievementsData?.achievId
    const rule = guidedWorkFoodRule(id)
    const bound = rule && { ...rule, id, fingerprint: fingerprint(condition, rule) }
    if (Object.isFrozen(condition)) frozenRules.set(condition, bound)
    return bound
}
function activeNode(state, context) {
    const task = readDraftField(state, 'tasks')?.find((entry) => entry.task_id === context.taskId)
    if (!task || task.finish_nodes?.includes(context.nodeId)) return null
    const node = task.nodes?.find((entry) => entry.node_id === context.nodeId)
    return node?.client_before === true ? node : null
}
function snapshot(state) {
    return {
        builds: (state.home?.builds ?? [])
            .filter((build) => build.build_type === 6 && build.locate)
            .map((build) => ({
                guid: build.guid,
                build_type: 6,
                locate: true,
                pet_canteen: { foods: (build.pet_canteen?.foods ?? []).map((food) => ({ ...food })) },
            })),
    }
}
function validateSnapshot(value) {
    ensure(object(value) && Array.isArray(value.builds), 'Invalid work-food stock snapshot', ErrorCode.GameConfig)
    const seen = new Set()
    const quantities = new Map()
    for (const build of value.builds) {
        ensure(
            object(build) &&
                positive(build.guid) &&
                !seen.has(build.guid) &&
                build.build_type === 6 &&
                build.locate === true &&
                Array.isArray(build.pet_canteen?.foods),
            'Invalid work-food snapshot building',
            ErrorCode.GameConfig,
        )
        seen.add(build.guid)
        const items = new Set()
        for (const food of build.pet_canteen.foods) {
            ensure(
                object(food) &&
                    positive(food.itemid) &&
                    positive(food.itemnum) &&
                    !items.has(food.itemid) &&
                    (food.itemtype === undefined || food.itemtype === 3),
                'Invalid work-food snapshot quantity',
                ErrorCode.GameConfig,
            )
            items.add(food.itemid)
            quantities.set(`${build.guid}:${food.itemid}`, food.itemnum)
        }
    }
    return quantities
}
function stockValue(rule, stock) {
    return guidedConditionValue(rule.id, { home: stock })
}
function recovery(state) {
    return workFraction(state.home?.productionWork?.stats?.recovery ?? 0)
}
function viewLedger(state) {
    const ledger = state.taskWorkFoodWitnesses
    ensure(ledger === undefined || object(ledger), 'Invalid work-food task witness ledger', ErrorCode.GameConfig)
    return ledger
}
function validateWitness(state, record, context, rule) {
    ensure(
        object(record) &&
            (record.version === 1 || record.version === 2) &&
            record.taskId === context.taskId &&
            record.epoch === (state.taskEpochs?.[context.taskId] ?? 0) &&
            record.nodeId === context.nodeId &&
            record.index === context.index &&
            positive(record.value) &&
            positive(record.target) &&
            typeof record.fingerprint === 'string' &&
            /^[a-f0-9]{64}$/.test(record.fingerprint),
        'Invalid work-food task witness',
        ErrorCode.GameConfig,
    )
    if (record.fingerprint !== rule.fingerprint) return false
    ensure(
        record.target === rule.target && record.value >= rule.target && object(record.source) && uint(record.source.at),
        'Invalid work-food witness source',
        ErrorCode.GameConfig,
    )
    const before = validateSnapshot(record.stockBefore),
        after = validateSnapshot(record.stockAfter)
    let removed = false
    for (const [key, count] of after)
        ensure(before.has(key) && before.get(key) >= count, 'Work-food witness stock increased', ErrorCode.GameConfig)
    for (const [key, count] of before) if ((after.get(key) ?? 0) < count) removed = true
    ensure(
        removed &&
            stockValue(rule, record.stockBefore) === record.value &&
            stockValue(rule, record.stockAfter) < rule.target,
        'Work-food witness never crossed its condition',
        ErrorCode.GameConfig,
    )
    if (record.version === 2) {
        // Timed workers credit their own satiety, not the production queue's
        // cumulative recovery. Match every deduction to the actual meal.
        const source = record.source
        ensure(
            source.kind === 'timed-labor-feeding' &&
                /^[1-9]\d*$/.test(source.petGuid) &&
                Array.isArray(source.transfers) &&
                workCompare(source.recovery, 0) > 0 &&
                workCompare(source.waste, 0) >= 0,
            'Invalid timed work-food source',
            ErrorCode.GameConfig,
        )
        let total = 0n
        const pending = new Map(before)
        for (const row of source.transfers) {
            ensure(
                row && positive(row.buildGuid) && positive(row.itemId) && positive(row.count) && positive(row.score),
                'Invalid timed work-food transfer',
                ErrorCode.GameConfig,
            )
            const key = row.buildGuid + ':' + row.itemId
            ensure(
                pending.get(key) - (after.get(key) ?? 0) === row.count,
                'Timed work-food deduction mismatch',
                ErrorCode.GameConfig,
            )
            pending.delete(key)
            total += BigInt(row.count) * BigInt(row.score)
        }
        ensure(
            [...pending].every(([key, count]) => after.get(key) === count) &&
                workCompare(total, workAdd(source.recovery, source.waste)) === 0,
            'Timed work-food recovery mismatch',
            ErrorCode.GameConfig,
        )
        return true
    }
    ensure(
        record.source.kind === 'production-work-feeding' &&
            typeof record.source.policyVersion === 'string' &&
            record.source.policyVersion.length > 0 &&
            object(record.source.recoveryBefore) &&
            object(record.source.recoveryAfter),
        'Invalid production work-food source',
        ErrorCode.GameConfig,
    )
    const first = workFraction(record.source.recoveryBefore),
        last = workFraction(record.source.recoveryAfter)
    ensure(
        workCompare(first, 0) >= 0 && workCompare(last, first) > 0 && workCompare(recovery(state), last) >= 0,
        'Work-food witness has no actual model recovery',
        ErrorCode.GameConfig,
    )
    return true
}

// Both producers replace the canteen rows on successful consumption. The
// previous home is still readable until this synchronous settlement ends.
// Inspect tasks only after an actual credit, before the next player action.
export function recordWorkFoodTaskWitnesses(state, previousHome, now, getGraphs) {
    const previous = readDraftField(previousHome, 'productionWork')?.stats?.recovery ?? 0
    const current = recovery(state)
    if (workCompare(current, previous) <= 0) return false
    return recordFoodTargets(state, previousHome, now, getGraphs, {
        kind: 'production-work-feeding',
        at: now,
        policyVersion: state.home.productionWork.policyVersion,
        recoveryBefore: workSerialize(workFraction(previous)),
        recoveryAfter: workSerialize(current),
    })
}

export function recordTimedFoodTargets(state, previousHome, now, getGraphs, petGuid, plan, credit) {
    return recordFoodTargets(state, previousHome, now, getGraphs, {
        kind: 'timed-labor-feeding',
        at: now,
        petGuid,
        transfers: plan.transfers,
        recovery: credit.recovery,
        waste: workSerialize(plan.waste),
    })
}

function recordFoodTargets(state, previousHome, now, getGraphs, source) {
    const tasks = readDraftField(state, 'tasks')
    if (!tasks?.length) return false
    const before = { home: previousHome }
    const candidates = []
    let graphs
    for (const task of tasks) {
        for (const node of task.nodes ?? []) {
            if (node.client_before !== true || task.finish_nodes?.includes(node.node_id)) continue
            const raw = (graphs ??= getGraphs()).get(task.task_id).nodes.get(node.node_id)
            const conditions = list(
                (raw?.__type_TaskConditionNodeData ?? raw?.__type_TaskConditonBranchNodeData)?.conditionList,
            )
            conditions.forEach((condition, index) => {
                const rule = ruleOf(condition)
                if (!rule) return
                const value = guidedConditionValue(rule.id, before)
                if (value < rule.target || guidedConditionValue(rule.id, state) >= rule.target) return
                candidates.push({ context: { taskId: task.task_id, nodeId: node.node_id, index }, rule, value })
            })
        }
    }
    if (!candidates.length) return false
    const stockBefore = snapshot(before)
    ensure(uint(now), 'Invalid work-food witness time', ErrorCode.GameConfig)
    const stockAfter = snapshot(state)
    let changed = false
    for (const { context, rule, value } of candidates) {
        const epoch = readDraftField(state, 'taskEpochs')?.[context.taskId] ?? 0
        const key = deliveryKey(state, context.taskId, context.nodeId, context.index),
            existing = viewLedger(state)?.[key]
        if (existing && validateWitness(state, existing, context, rule)) continue
        const record = {
            version: source.kind === 'production-work-feeding' ? 1 : 2,
            taskId: context.taskId,
            epoch,
            nodeId: context.nodeId,
            index: context.index,
            fingerprint: rule.fingerprint,
            value,
            target: rule.target,
            stockBefore: structuredClone(stockBefore),
            stockAfter: structuredClone(stockAfter),
            source: structuredClone(source),
        }
        ensure(validateWitness(state, record, context, rule), 'New work-food witness is invalid', ErrorCode.GameConfig)
        state.taskWorkFoodWitnesses = { ...state.taskWorkFoodWitnesses, [key]: record }
        changed = true
    }
    if (changed) {
        const revision = state.taskWorkFoodWitnessRevision ?? 0
        ensure(
            Number.isSafeInteger(revision) && revision >= 0 && revision < Number.MAX_SAFE_INTEGER,
            'Invalid work-food witness revision',
            ErrorCode.GameConfig,
        )
        state.taskWorkFoodWitnessRevision = revision + 1
    }
    return changed
}

export function workFoodTaskConditionValue(condition, state, context, current) {
    if (!context || readDraftField(state, 'taskWorkFoodWitnesses') === undefined || !activeNode(state, context))
        return current
    const rule = ruleOf(condition)
    if (!rule) return current
    const record = viewLedger(state)?.[deliveryKey(state, context.taskId, context.nodeId, context.index)]
    if (!record || !validateWitness(state, record, context, rule)) return current
    if (context.phase === 'after' && activeNode(state, context).client_cond_after?.[context.index] !== true)
        return current
    return Math.max(current, record.value)
}

export function clearWorkFoodTaskWitnesses(state, taskId, nodeId) {
    const ledger = viewLedger(state)
    if (!ledger) return false
    const prefix = nodeId === undefined ? `${taskId}:` : `${taskId}:${state.taskEpochs?.[taskId] ?? 0}:${nodeId}:`
    let changed = false
    for (const key of Object.keys(ledger))
        if (key.startsWith(prefix)) {
            delete ledger[key]
            changed = true
        }
    if (changed && !Object.keys(ledger).length) delete state.taskWorkFoodWitnesses
    return changed
}
