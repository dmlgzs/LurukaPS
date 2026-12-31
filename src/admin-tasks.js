import { AdminError } from './admin-gm.js'
import {
    TaskGraphs,
    acceptTask,
    nodeConditions,
    conditionValue,
    conditionTargetValue,
    taskUnlocked,
    taskSnapshot,
    asList,
    makeNode,
    taskVisibleAtLevel,
} from './tasks.js'
import { taskPackageEligible, taskPackageRestoreRequired } from './task-package-scope.js'
import { deliveryKey } from './task-delivery.js'
import { taskStepRows } from './task-step-rows.js'
import { liveTaskContextReason, liveTaskNodeReason, liveTaskGuard, liveTaskEditScope } from './live-task-edit.js'
import { clearTaskRangeSignals } from './task-range-signal-state.js'
import { currentTaskAvailable } from './task-compatibility.js'

const types = { 1: '主线', 2: '支线', 3: '引导', 4: '活动', 7: '每日随机', 9: '历程', 11: '副本' }
const nodeTypes = {
    10: '开始',
    20: '动作',
    30: '条件',
    31: '开始条件',
    32: '失败条件',
    33: '收集',
    34: '分支',
    50: '结束',
    60: '跳转',
}
const check = (ok, message, status = 400) => {
    if (!ok) throw new AdminError(status, message)
}
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)

export function taskFlowNodes(graph) {
    const reachable = new Set(),
        stack = [graph.start]
    while (stack.length) {
        const id = stack.pop()
        if (reachable.has(id)) continue
        reachable.add(id)
        stack.push(...asList(graph.nodes.get(id).nextNodeIdList).slice().reverse())
    }
    const incoming = new Map([...reachable].map((id) => [id, 0]))
    for (const id of reachable)
        for (const next of new Set(asList(graph.nodes.get(id).nextNodeIdList)))
            incoming.set(next, incoming.get(next) + 1)
    const pending = new Set(reachable),
        result = []
    while (pending.size) {
        // Cycles have no linear order; resume at the first discovered node.
        const id = [...pending].find((id) => incoming.get(id) === 0) ?? pending.values().next().value
        pending.delete(id)
        result.push({ ...graph.nodes.get(id), reachable: true })
        for (const next of new Set(asList(graph.nodes.get(id).nextNodeIdList)))
            incoming.set(next, incoming.get(next) - 1)
    }
    for (const node of graph.nodes.values()) if (!reachable.has(node.id)) result.push({ ...node, reachable: false })
    return result
}

function mainTaskRanks(rows) {
    const dependencies = new Map(
        rows.map((row) => [
            row.id,
            String(row.unlockcondition ?? '')
                .split('|')
                .map((rule) => rule.split('#').map(Number))
                .filter(([kind, id]) => [2007, 12045].includes(kind) && uint(id) && id > 0)
                .map(([, id]) => id),
        ]),
    )
    const ranks = new Map(),
        visiting = new Set()
    const depth = (id) => {
        if (ranks.has(id)) return ranks.get(id)
        if (visiting.has(id)) return 0
        visiting.add(id)
        const rank = Math.max(
            0,
            ...dependencies
                .get(id)
                .filter((id) => dependencies.has(id))
                .map((id) => depth(id) + 1),
        )
        visiting.delete(id)
        ranks.set(id, rank)
        return rank
    }
    for (const row of rows) if (row.type === 1) depth(row.id)
    return ranks
}

export class AdminTasks {
    constructor(gm) {
        this.gm = gm
        this.tables = gm.game.tables
        this.graphs = new TaskGraphs(this.tables)
        this.mainRanks = mainTaskRanks(this.tables.get('task'))
    }
    base(state, config) {
        const active = (state.tasks ?? []).find((t) => t.task_id === config.id),
            record = (state.taskRecords ?? []).find((t) => t.task_id === config.id)
        return {
            id: config.id,
            name: config.name || `未命名 · ${config.id}`,
            type: config.type,
            typeName: types[config.type] ?? `其他 · ${config.type}`,
            status: active ? 'active' : record?.count > 0 ? 'completed' : 'unaccepted',
            completionCount: record?.count ?? 0,
        }
    }
    list(state, { query = '', type = '', status = '', page = 1 } = {}) {
        check(
            typeof query === 'string' && query.length <= 100 && uint(page) && page > 0 && page <= 1000000,
            '任务检索参数无效',
        )
        check(['', 'active', 'completed', 'unaccepted'].includes(status), '任务状态筛选无效')
        const rows = this.tables.get('task'),
            q = query.toLocaleLowerCase()
        const all = rows
            .map((c) => this.base(state, c))
            .filter(
                (c) =>
                    (!type || String(c.type) === type) &&
                    (!status || c.status === status) &&
                    `${c.name} ${c.id}`.toLocaleLowerCase().includes(q),
            )
        const order = { active: 0, unaccepted: 1, completed: 2 }
        const mains = all
            .filter((row) => row.type === 1)
            .sort(
                (a, b) =>
                    Number(b.status === 'active') - Number(a.status === 'active') ||
                    this.mainRanks.get(b.id) - this.mainRanks.get(a.id),
            )
        all.sort((a, b) => order[a.status] - order[b.status] || a.id - b.id)
        // Replace only main-task positions, preserving other categories' order.
        let mainIndex = 0
        for (let i = 0; i < all.length; i++) if (all[i].type === 1) all[i] = mains[mainIndex++]
        return {
            items: all.slice((page - 1) * 20, page * 20),
            total: all.length,
            page,
            types: [...new Set(rows.map((r) => r.type))]
                .sort((a, b) => a - b)
                .map((id) => ({ id, name: types[id] ?? `其他 · ${id}` })),
        }
    }
    graph(id, state) {
        const graph = this.graphs.get(id)
        check(taskPackageEligible(graph.config), '该任务不属于当前部署任务包', 409)
        check(!taskPackageRestoreRequired(state, id), '该任务有隔离存档，须先恢复正确的任务包上下文', 409)
        for (const node of graph.nodes.values())
            check(
                asList(node.nextNodeIdList).every((id) => graph.nodes.has(id)),
                `节点${node.id}引用的后继配置缺失`,
            )
        return graph
    }
    detail(state, id) {
        const config = this.tables.find('task', id)
        check(config, '当前任务配置不存在', 404)
        const result = {
            ...this.base(state, config),
            description: config.desc ?? '',
            repeatable: config.canRepeat === 1,
        }
        let graph
        try {
            graph = this.graph(id, state)
        } catch (error) {
            return { ...result, editable: false, reason: error.message, nodes: [], suggestedActive: [] }
        }
        const active = (state.tasks ?? []).find((t) => t.task_id === id)
        const steps = taskStepRows(this.tables, id)
        let unlocked = false
        try {
            unlocked = taskUnlocked(graph, state, {
                tables: this.tables,
                accepting: true,
                activityCatalog: this.gm.game.activities,
                now: this.gm.game.clock(),
            })
        } catch {
            /* Precondition inspection never invents progress. */
        }
        const contextMissing = graph.dungeonId && state.storyCampaign?.dungeon_id !== graph.dungeonId
        return {
            ...result,
            editable: !contextMissing,
            reason: contextMissing ? '该任务属于副本流程，须在对应副本存档上下文中修改' : '',
            unlocked,
            trace: !!active?.client_trace,
            epoch: state.taskEpochs?.[id] ?? 0,
            suggestedActive: asList(graph.nodes.get(graph.start).nextNodeIdList),
            nodes: taskFlowNodes(graph).map((node) => {
                const saved = active?.nodes.find((n) => n.node_id === node.id)
                return {
                    id: node.id,
                    reachable: node.reachable,
                    type: node.nodeType,
                    typeName: nodeTypes[node.nodeType] ?? `类型${node.nodeType}`,
                    name: steps.find((s) => s.nodeId === node.id)?.desc || node.name || '',
                    next: asList(node.nextNodeIdList),
                    state: saved
                        ? 'active'
                        : active?.finish_nodes.includes(node.id) || (!active && result.status === 'completed')
                          ? 'finished'
                          : 'unstarted',
                    canActivate:
                        node.nodeType !== 10 && (node.id === graph.end || asList(node.nextNodeIdList).length > 0),
                    canFinish: node.id !== graph.end,
                    conditions: nodeConditions(node).map((condition, index) => {
                        const override = state.taskGoalOverrides?.[deliveryKey(state, id, node.id, index)]
                        let value = saved?.node_values?.[index] ?? 0
                        try {
                            value = conditionValue(condition, state, {
                                taskId: id,
                                nodeId: node.id,
                                index,
                                tables: this.tables,
                                nodeConfig: node,
                            })
                        } catch {}
                        let target = null,
                            error = ''
                        try {
                            target = conditionTargetValue(condition)
                        } catch (e) {
                            error = e.message
                        }
                        return {
                            index,
                            id: condition.conditionId,
                            target,
                            error,
                            value,
                            override: override ?? null,
                        }
                    }),
                }
            }),
            rewardNote: '管理操作本身不发奖励，后续领奖沿用现有游戏行为。',
        }
    }
    clearPending(state, id) {
        for (const field of ['pendingTaskStorySync', 'pendingTaskScene', 'pendingCharacterTask'])
            if (state[field]?.task_id === id) delete state[field]
        const extra = state.pendingTaskStorySync?.extra
        if (extra?.new_task_ids) extra.new_task_ids = extra.new_task_ids.filter((task) => task !== id)
    }
    liveDetails(state, id) {
        const detail = this.detail(state, id)
        const task = state.tasks?.find((row) => row.task_id === id)
        const session = this.gm.connection(state.player.basic_info.id)?.session
        let reason = detail.reason || liveTaskContextReason(this.gm, state)
        if (!reason && (!task || task.nodes.length !== 1 || task.final_time))
            reason = '首版仅支持已经接取且只有一个当前节点的任务'
        if (!reason && (!currentTaskAvailable(this.tables, id) || !taskVisibleAtLevel(this.tables, state, task)))
            reason = '该任务当前在客户端不可见，暂不支持在线修改'
        const graph = !reason ? this.graph(id, state) : null
        if (!reason && graph.dungeonId) reason = '副本任务暂不支持在线修改'
        if (!reason) reason = liveTaskNodeReason(graph, task.nodes[0].node_id)
        if (!reason && task.nodes[0].client_cond_after?.some(Boolean))
            reason = '当前节点正在提交完成，请等待流程结束后重新读取'
        const guard = session?.token ? liveTaskGuard(state, id, session.token) : null
        const reachable = new Set(detail.nodes.filter((node) => node.reachable).map((node) => node.id))
        return {
            ...detail,
            onlineEditable: !reason,
            onlineReason: reason,
            nodes: detail.nodes.map((node) => ({
                ...node,
                onlineReason:
                    reason ||
                    (!reachable.has(node.id)
                        ? '节点未连接任务起点'
                        : task.finish_nodes.includes(node.id) || task.reward_nodes?.includes(node.id)
                          ? '已完成或已领奖节点仅支持离线处理，在线保留历史记录'
                          : guard?.retiredNodes.includes(node.id)
                            ? '本连接已离开该节点，请重新登录后再处理'
                            : liveTaskNodeReason(graph, node.id)),
            })),
        }
    }
    liveTarget(state, id) {
        const task = state.tasks?.find((row) => row.task_id === id)
        const epoch = state.taskEpochs?.[id] ?? 0
        const prefix = `${id}:${epoch}:`
        const graph = this.graph(id, state)
        return {
            task,
            epoch,
            record: state.taskRecords?.find((row) => row.task_id === id),
            overrides: Object.entries(state.taskGoalOverrides ?? {}).filter(([key]) => key.startsWith(prefix)),
            guard: state.taskLiveEditGuards?.[id],
            values: task?.nodes.map((node) =>
                nodeConditions(graph.nodes.get(node.node_id)).map((condition, index) =>
                    conditionValue(condition, state, {
                        taskId: id,
                        nodeId: node.node_id,
                        index,
                        nodeConfig: graph.nodes.get(node.node_id),
                        tables: this.tables,
                    }),
                ),
            ),
        }
    }
    checkLive(state, operation) {
        check(object(operation) && uint(operation.taskId) && operation.taskId > 0, '首版仅支持在线修改已接任务', 409)
        const detail = this.liveDetails(state, operation.taskId)
        check(detail.onlineEditable, detail.onlineReason, 409)
        check(
            Object.keys(operation).every((key) =>
                ['taskId', 'status', 'activeNodes', 'finishedNodes', 'goals', 'trace', 'release'].includes(key),
            ),
            '含不支持的任务修改字段',
        )
        const task = state.tasks.find((row) => row.task_id === operation.taskId)
        if (operation.release !== undefined) check(typeof operation.release === 'boolean', '清除覆盖标记无效')
        if (operation.release === true) {
            check(
                Object.keys(operation).every((key) => ['taskId', 'release'].includes(key)),
                '清除覆盖不能附带节点修改',
            )
            return task.nodes[0].node_id
        }
        check(operation.status === 'active', '在线仅允许修改已接任务的当前节点，不修改整个任务状态', 409)
        check(Array.isArray(operation.activeNodes) && operation.activeNodes.length === 1, '必须选择一个当前节点')
        const target = detail.nodes.find((node) => node.id === operation.activeNodes[0])
        check(target && !target.onlineReason, target?.onlineReason || '当前节点无效', 409)
        if (operation.finishedNodes !== undefined)
            check(
                Array.isArray(operation.finishedNodes) &&
                    operation.finishedNodes.length === task.finish_nodes.length &&
                    new Set(operation.finishedNodes).size === task.finish_nodes.length &&
                    task.finish_nodes.every((id) => operation.finishedNodes.includes(id)),
                '在线编辑保留已完成节点，请勿修改历史记录',
                409,
            )
        return target.id
    }
    applyLive(state, operation, context = null) {
        const target = this.checkLive(state, operation)
        const id = operation.taskId,
            graph = this.graph(id, state),
            task = state.tasks.find((row) => row.task_id === id)
        const previous = task.nodes[0].node_id,
            changed = previous !== target
        if (changed) {
            const session = this.gm.connection(state.player.basic_info.id).session
            const old = liveTaskGuard(state, id, session.token)
            ;(state.taskLiveEditGuards ??= {})[id] = {
                version: 1,
                epoch: state.taskEpochs?.[id] ?? 0,
                scope: liveTaskEditScope(session.token),
                retiredNodes: [...new Set([...(old?.retiredNodes ?? []), previous])],
            }
            clearTaskRangeSignals(state, id)
            task.nodes = [makeNode(graph, target, state)]
        }
        if (operation.release) {
            const prefix = `${id}:${state.taskEpochs?.[id] ?? 0}:`
            for (const key of Object.keys(state.taskGoalOverrides ?? {}))
                if (key.startsWith(prefix)) delete state.taskGoalOverrides[key]
        } else {
            const goals = operation.goals ?? [],
                seen = new Set()
            check(Array.isArray(goals) && goals.length <= 2000, '目标覆盖数量无效')
            for (const goal of goals) {
                check(
                    object(goal) &&
                        Object.keys(goal).every((key) => ['nodeId', 'index', 'value'].includes(key)) &&
                        goal.nodeId === target &&
                        uint(goal.index),
                    '只能修改当前节点的有效目标',
                )
                const condition = nodeConditions(graph.nodes.get(target))[goal.index],
                    key = deliveryKey(state, id, target, goal.index)
                check(condition && !seen.has(key), '任务目标索引无效或重复')
                seen.add(key)
                check(
                    goal.value === null || (uint(goal.value) && goal.value <= conditionTargetValue(condition)),
                    '目标值超出当前配置范围',
                )
                if (goal.value === null) delete state.taskGoalOverrides?.[key]
                else (state.taskGoalOverrides ??= {})[key] = goal.value
            }
            if (operation.trace !== undefined) {
                check(typeof operation.trace === 'boolean', '追踪状态无效')
                task.client_trace = operation.trace
                ;(state.taskTraceChoices ??= {})[`${id}:${state.taskEpochs?.[id] ?? 0}`] = task.client_trace
            }
        }
        const node = task.nodes[0]
        node.node_values = nodeConditions(graph.nodes.get(target)).map((condition, index) =>
            conditionValue(condition, state, {
                taskId: id,
                nodeId: target,
                index,
                tables: this.tables,
                nodeConfig: graph.nodes.get(target),
            }),
        )
        if (context) {
            if (changed) context.pushBefore('CSProtoTaskSync', { del_tasks: [id], del_trace_list: [id] })
            const snapshot = taskSnapshot(this.tables, state)
            context.pushBefore('CSProtoTaskSync', {
                ...snapshot,
                del_trace_list: [...new Set([...snapshot.del_trace_list, ...(!task.client_trace ? [id] : [])])],
            })
        }
        this.validate(state)
        return {
            label: operation.release ? '清除任务目标覆盖' : '修改在线任务节点',
            summary: [
                ['任务', `${graph.config.name || '任务'} · ${id}`],
                ['当前节点', `${previous} → ${target}`],
                ['目标进度', node.node_values.join('、')],
                ['奖励', '不发放奖励，保留已领奖与已完成记录'],
            ],
            warnings: ['首版保留当前任务轮次；已离开的节点在本连接内不再在线回退。'],
        }
    }
    apply(state, operation) {
        check(object(operation) && uint(operation.taskId) && operation.taskId > 0, '任务参数无效')
        check(
            Object.keys(operation).every((k) =>
                ['taskId', 'status', 'activeNodes', 'finishedNodes', 'goals', 'trace', 'release'].includes(k),
            ),
            '含不支持的任务修改字段',
        )
        const id = operation.taskId,
            graph = this.graph(id, state),
            before = this.detail(state, id)
        check(before.editable, before.reason, 409)
        const epoch = state.taskEpochs?.[id] ?? 0
        const rewardNodes = (state.tasks ?? []).find((t) => t.task_id === id)?.reward_nodes ?? []
        const summary = [['任务', `${before.name} · ${id}`]]
        const warnings = ['不回滚剧情选择、地图变化、掉落和已消耗道具；重走节点可能再次触发场景动作或消耗。']
        if (operation.release === true) {
            const prefix = `${id}:${epoch}:`
            for (const key of Object.keys(state.taskGoalOverrides ?? {}))
                if (key.startsWith(prefix)) delete state.taskGoalOverrides[key]
            const task = state.tasks?.find((t) => t.task_id === id)
            for (const node of task?.nodes ?? [])
                node.node_values = nodeConditions(graph.nodes.get(node.node_id)).map((c, index) =>
                    conditionValue(c, state, {
                        taskId: id,
                        nodeId: node.node_id,
                        index,
                        tables: this.tables,
                        nodeConfig: graph.nodes.get(node.node_id),
                    }),
                )
            summary.push(['变更', '清除本任务当前轮次的目标覆盖，按游戏事实计算'])
        } else {
            check(['active', 'completed', 'unaccepted'].includes(operation.status), '任务状态无效')
            state.tasks ??= []
            state.taskRecords ??= []
            const record = state.taskRecords.find((r) => r.task_id === id)
            this.clearPending(state, id)
            state.tasks = state.tasks.filter((t) => t.task_id !== id)
            if (operation.status === 'unaccepted') {
                if (record) record.count = 0
            } else if (operation.status === 'completed') {
                if (record) {
                    record.count = Math.max(1, record.count)
                    record.time = this.gm.game.clock()
                } else state.taskRecords.push({ task_id: id, count: 1, time: this.gm.game.clock() })
            } else {
                if (record) record.count = 0
                const active = operation.activeNodes ?? asList(graph.nodes.get(graph.start).nextNodeIdList),
                    finished = operation.finishedNodes ?? [graph.start]
                check(Array.isArray(active) && active.length === 1, '进行中的任务必须且只能选择一个“当前节点”')
                check(
                    Array.isArray(finished) &&
                        new Set(finished).size === finished.length &&
                        finished.every((n) => graph.nodes.has(n) && n !== graph.end && !active.includes(n)),
                    '已完成节点无效、重复或与当前节点重叠',
                )
                check(
                    active.every(
                        (n) =>
                            uint(n) &&
                            graph.nodes.has(n) &&
                            graph.nodes.get(n).nodeType !== 10 &&
                            (n === graph.end || asList(graph.nodes.get(n).nextNodeIdList).length > 0),
                    ),
                    '当前节点无效，请选择开始节点的后继或有效流程节点',
                )
                const task = acceptTask(graph, state, this.gm.game.clock(), active)
                task.finish_nodes = [...finished]
                task.reward_nodes = [...rewardNodes]
                if (operation.trace !== undefined) check(typeof operation.trace === 'boolean', '追踪状态无效')
                task.client_trace = operation.trace ?? graph.config.type === 1
                state.taskTraceChoices ??= {}
                state.taskTraceChoices[`${id}:${state.taskEpochs[id]}`] = task.client_trace
                const goals = operation.goals ?? []
                check(Array.isArray(goals) && goals.length <= 2000, '目标覆盖数量无效')
                const seen = new Set()
                for (const goal of goals) {
                    check(
                        object(goal) &&
                            Object.keys(goal).every((k) => ['nodeId', 'index', 'value'].includes(k)) &&
                            active.includes(goal.nodeId),
                        '只能覆盖当前节点的目标',
                    )
                    const condition = nodeConditions(graph.nodes.get(goal.nodeId))[goal.index],
                        key = deliveryKey(state, id, goal.nodeId, goal.index)
                    check(uint(goal.index) && condition && !seen.has(key), '任务目标索引无效或重复')
                    seen.add(key)
                    check(
                        goal.value === null || (uint(goal.value) && goal.value <= conditionTargetValue(condition)),
                        '目标值超出当前配置范围',
                    )
                    if (goal.value !== null) (state.taskGoalOverrides ??= {})[key] = goal.value
                }
                for (const node of task.nodes)
                    node.node_values = nodeConditions(graph.nodes.get(node.node_id)).map((c, index) =>
                        conditionValue(c, state, {
                            taskId: id,
                            nodeId: node.node_id,
                            index,
                            nodeConfig: graph.nodes.get(node.node_id),
                            tables: this.tables,
                        }),
                    )
                summary.push(
                    ['当前节点', active.join('、')],
                    ['已完成节点', finished.join('、') || '无'],
                    [
                        '目标覆盖',
                        goals
                            .filter((g) => g.value !== null)
                            .map((g) => `${g.nodeId}/${g.index + 1}=${g.value}`)
                            .join('、') || '按实际事实计算',
                    ],
                )
                if (!before.unlocked)
                    warnings.push(
                        '普通接取条件未满足：仅修改当前任务数据，不补前置条件；游戏中仍可能按原规则隐藏或推进。',
                    )
            }
            summary.push([
                '状态',
                `${{ active: '进行中', unaccepted: '未接取', completed: '已完成' }[before.status]} → ${{ active: '进行中', unaccepted: '未接取', completed: '已完成' }[operation.status]}`,
            ])
        }
        summary.push(['奖励', '管理操作不发奖励，领奖沿用现有游戏行为'])
        this.validate(state)
        return { summary, warnings, label: operation.release ? '清除任务目标覆盖' : '修改任务流程' }
    }
    validate(state) {
        this.gm.protocol.encode(this.gm.protocol.byName.get('CSProtoTaskSync').rsp, taskSnapshot(this.tables, state))
    }
}
