import { markAchievementSource } from '../dirty-rows.js'
import { queueGrantedHeroes } from '../hero-change-sources.js'
import { observeAcceptedHeroVitals, invalidateTrackedHeroes, invalidateMedicineContext } from '../medicine-state.js'
import { ErrorCode } from '../error-codes.js'
import { purchaseMonthly, monthlyPayload } from '../monthly-card.js'
import { giveAllRewards } from '../give-all.js'
import { gmRosterCatalogue, gmHeroRewards, gmPetRewards } from '../gm-roster-catalogue.js'
import { withPetAcquisitionRequest, PetAcquisitionSource } from '../pet-acquisition-context.js'
import { settlePetHandbookReports } from '../pet-handbook-report.js'
import { unlockCurrentGmWorldPoints } from '../gm-world-points.js'
import { ownedMountSaddles } from '../mounts.js'
import { ensure, syncPlayer } from './common.js'
import { grantRewards } from '../rewards.js'
import { syncLinkPower } from '../currency.js'
import { markAdminAcquisitionDraft } from '../home-currency-acquisition.js'
import { heroModules, heroBattleLimits, syncBattle } from '../battle.js'
import { setGmBattleBoost, setGmCatchGuaranteed } from '../gm-session-battle.js'
import { gmHelpMessages, gmHelpText } from '../gm-help.js'
import { serverChatNotice } from '../server-chat.js'
import { fillArenaHandSp } from '../npc-kibo-sp.js'
import { finishHomeWaits, homeWaitKinds, homeWaitsMessage } from '../home-finish-waits.js'
import { rememberMap, worldSync } from './world.js'
import { deliveryKey } from '../task-delivery.js'
import { applyGMPetAppearance, parseGMPetSpecial } from '../gm-pet-appearance.js'
import { finalizeFlashBirthGenes } from '../pet-flash-birth-genes.js'
import { petGrade } from '../pets.js'
import {
    TaskGraphs,
    acceptAvailableSideTasks,
    clearDevelopmentTasks,
    conditionSatisfied,
    conditionTargetValue,
    conditionValue,
    nodeConditions,
    taskSnapshot,
} from '../tasks.js'
const help =
    'help | acceptall [dev] | cleardevtasks | giveall | giveallgifts | giveallheroes (allheroes) | giveallpets (allpets) | unlockallsaddles (allsaddles) | item <id> <count> | give <type> <id> <count> [pet-special] | gold <count> | diamond <count> | level <level> | monthcard <count> | statboost [on|off] | catchalways [on|off] | heal | duelsp <pet-config-id-or-guid> | finishwait [all|hatch|production|farm] | tp <birth-point-id> | taskgoal | unlockmaps | unlockpoints (allpoints)'
const decoder = new TextDecoder('utf-8', { fatal: true })
function string(value) {
    const bytes = Buffer.from(value ?? '', 'base64')
    ensure(bytes.length <= 512, 'GM argument is too long')
    try {
        return decoder.decode(bytes)
    } catch {
        ensure(false, 'GM command is not UTF-8')
    }
}
function integer(value, max = 1000000) {
    ensure(/^\d+$/.test(value ?? ''), 'Expected positive integer')
    const n = Number(value)
    ensure(Number.isSafeInteger(n) && n > 0 && n <= max, 'GM number outside allowed range')
    return n
}
function currentTask(tables, state) {
    const tasks = state.tasks ?? [],
        main = (t) => tables.find('task', t.task_id)?.type === 1
    return (
        tasks.find((t) => t.client_trace && main(t)) ??
        tasks.find(main) ??
        tasks.find((t) => t.client_trace) ??
        tasks[0]
    )
}
export function createGMRunner({ enabled = true } = {}) {
    let graphs
    const execute = (c, request) => {
        ensure(enabled, 'Local GM commands are disabled')
        const text = string(request.command).trim()
        ensure(text && text.length <= 512, 'Empty GM command')
        const parts = text.split(/\s+/),
            name = parts.shift().toLowerCase(),
            args = [...parts, ...(request.args ?? []).map(string)]
        ensure(args.length <= 8, 'Too many GM arguments')
        let result
        const count = (n) => ensure(args.length === n, 'Usage: ' + help)
        if (name === 'help') {
            count(0)
            result = gmHelpText
        } else if (name === 'acceptall') {
            ensure(args.length <= 1 && (!args.length || args[0].toLowerCase() === 'dev'), 'Usage: acceptall [dev]')
            graphs ??= new TaskGraphs(c.tables)
            const { added, unavailable } = acceptAvailableSideTasks(c.tables, c.state, c.now, graphs, {
                includeDev: args.length === 1,
                activityCatalog: c.activityCatalog,
            })
            if (added.length) {
                const barrier = c.state.pendingTaskStorySync
                if (barrier) {
                    barrier.extra ??= {}
                    barrier.extra.new_task_ids = [...new Set([...(barrier.extra.new_task_ids ?? []), ...added])]
                } else c.pushBefore('CSProtoTaskSync', { ...taskSnapshot(c.tables, c.state), new_task_ids: added })
            }
            result = 'Accepted ' + added.length + ' available unfinished non-main tasks'
            if (unavailable.length) result += '; unavailable task configuration: ' + unavailable.join(',')
        } else if (name === 'cleardevtasks') {
            count(0)
            const ids = clearDevelopmentTasks(c.tables, c.state)
            if (ids.length) {
                const barrier = c.state.pendingTaskStorySync
                if (barrier) {
                    barrier.extra ??= {}
                    for (const field of ['del_tasks', 'del_trace_list'])
                        barrier.extra[field] = [...new Set([...(barrier.extra[field] ?? []), ...ids])]
                } else
                    c.pushBefore('CSProtoTaskSync', {
                        ...taskSnapshot(c.tables, c.state),
                        del_tasks: ids,
                        del_trace_list: ids,
                    })
            }
            result = 'Removed ' + ids.length + ' active development/test tasks'
        } else if (name === 'giveallgifts') {
            count(0)
            const ids = new Set()
            const items = c.tables.get('common_item').filter((item) => {
                if (ids.has(item.id)) return false
                const gift = item.type === 110 && c.tables.find('hero_favorability_gift', item.id)
                const furniture = item.type === 111 && c.tables.find('home_dorm_furniture', item.id)
                if (!gift && !(furniture && c.tables.find('hero', furniture.heroId))) return false
                ids.add(item.id)
                return true
            })
            ensure(items.length > 0, 'Hero gift catalog is empty', ErrorCode.GameConfig)
            grantRewards(
                c.tables,
                c.state,
                items.map((item) => ({ itemtype: 3, itemid: item.id, itemnum: 999 })),
            )
            syncPlayer({ ...c, push: c.pushBefore })
            result = 'Granted ' + items.length + ' hero gifts x999 each'
        } else if (['giveallheroes', 'allheroes', 'giveallpets', 'allpets'].includes(name)) {
            count(0)
            const heroes = name === 'giveallheroes' || name === 'allheroes'
            const catalogue = gmRosterCatalogue(c.tables, heroes ? 'heroes' : 'pets')
            const rewards = heroes ? gmHeroRewards(c.tables, c.state) : gmPetRewards(c.tables, c.state)
            if (rewards.length) {
                grantRewards(c.tables, c.state, rewards)
                const update = { ...c, push: c.pushBefore }
                if (heroes) {
                    // Match new-hero gacha: base identities before attributes,
                    // without unrelated full-player currency callbacks.
                    syncPlayer(update, { heros_info: c.state.player.heros_info })
                    syncBattle(update)
                } else syncPlayer(update)
            }
            result =
                'Ensured ' +
                (heroes ? catalogue.heroes.length : catalogue.pets.length) +
                (heroes ? ' permanent hero configurations; added ' : ' permanent pet configurations; added ') +
                rewards.length
        } else if (name === 'unlockallsaddles' || name === 'allsaddles') {
            count(0)
            const ids = c.tables.get('mount_saddle').map((row) => row.id)
            ensure(
                ids.length > 0 &&
                    new Set(ids).size === ids.length &&
                    ids.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff),
                'Mount saddle catalogue is unavailable or malformed',
                ErrorCode.GameConfig,
            )
            const owned = new Set(ownedMountSaddles(c.tables, c.state)),
                rewards = ids.filter((id) => !owned.has(id)).map((itemid) => ({ itemtype: 25, itemid, itemnum: 1 }))
            if (rewards.length) grantRewards(c.tables, c.state, rewards)
            // Game publishes the complete6565 snapshot and initial air choice
            // after PetInfoSync, before ACK, just like a real saddle reward.
            result = 'Ensured ' + ids.length + ' current mount saddles; added ' + rewards.length
        } else if (name === 'giveall') {
            count(0)
            const rewards = giveAllRewards(c.tables, c.state)
            grantRewards(c.tables, c.state, rewards)
            syncPlayer({ ...c, push: c.pushBefore })
            result = `Granted all ${rewards.filter((r) => r.itemtype === 3).length} common items (999 each, nonstackable 1); ensured one of every soul essence`
        } else if (['item', 'additem', 'give', 'gold', 'diamond'].includes(name)) {
            let reward, appearance
            if (name === 'give') {
                ensure(args.length === 3 || args.length === 4, 'Usage: give <type> <id> <count> [pet-special]')
                reward = {
                    itemtype: integer(args[0], 255),
                    itemid: integer(args[1], 0xffffffff),
                    itemnum: integer(args[2]),
                }
                if (args.length === 4) {
                    ensure(reward.itemtype === 5, '特殊类型只适用于普通奇波奖励（类型5）')
                    appearance = parseGMPetSpecial(args[3])
                    applyGMPetAppearance(c.tables, { config_id: reward.itemid }, appearance, () => 0)
                }
            } else if (name === 'item' || name === 'additem') {
                count(2)
                reward = { itemtype: 3, itemid: integer(args[0], 0xffffffff), itemnum: integer(args[1]) }
            } else {
                count(1)
                reward = { itemtype: 10, itemid: name === 'gold' ? 2 : 1, itemnum: integer(args[0]) }
            }
            const granted = grantRewards(c.tables, c.state, [reward])
            if (appearance)
                for (const item of granted) {
                    const pet = c.state.pets.find((pet) => pet.guid === item.guid)
                    ensure(pet, 'New GM pet instance is missing', ErrorCode.GameConfig)
                    applyGMPetAppearance(c.tables, pet, appearance)
                    if (finalizeFlashBirthGenes(c.tables, pet)?.changed) pet.grade = petGrade(c.tables, pet)
                }
            if (reward.itemtype === 1 && c.combatSnapshotsHandled) queueGrantedHeroes(c, granted)
            else syncPlayer({ ...c, push: c.pushBefore })
            result = `Granted ${reward.itemtype}:${reward.itemid} x${reward.itemnum}`
            if (appearance) result += ` · ${appearance.name}`
        } else if (name === 'monthcard') {
            count(1)
            const quantity = integer(args[0])
            const sdk = Number(
                    c.tables.get('mall_game').find((x) => x.title === 'MONTHLY_CADR_PURCHASE_SDK_ID')?.value ?? 5001,
                ),
                config =
                    c.tables.find('monthly_card', sdk) ??
                    c.tables.get('monthly_card').find((x) => x.purchaseSdkID === sdk)
            ensure(config, 'Monthly card configuration missing')
            const resultCard = purchaseMonthly(c, config, quantity)
            syncPlayer({ ...c, push: c.pushBefore })
            c.pushBefore('SCProtoMonthlyCardInfoSync', monthlyPayload(c.state, resultCard.first))
            result = 'Monthly card +' + config.day * quantity + ' days'
        } else if (name === 'level') {
            count(1)
            const level = integer(args[0], Math.max(...c.tables.get('player_level').map((x) => x.id)))
            ensure(c.tables.find('player_level', level), 'Unknown player level')
            markAchievementSource(c.state, 'level')
            c.state.player.basic_info.lv = level
            c.state.player.basic_info.exp = 0
            syncLinkPower(c.tables, c.state)
            syncPlayer(
                { ...c, push: c.pushBefore },
                { basic_info: c.state.player.basic_info, attr_infos: c.state.player.attr_infos },
            )
            result = `Player level ${level}`
        } else if (name === 'statboost') {
            ensure(args.length <= 1 && (!args.length || ['on', 'off'].includes(args[0])), 'Usage: statboost [on|off]')
            const enabled = args[0] !== 'off'
            setGmBattleBoost(c, enabled)
            syncBattle({ ...c, push: c.pushBefore })
            result = enabled
                ? 'Session ATK/DEF/max HP +10000 for active heroes and pets (no stacking; current connection only)'
                : 'Session stat boost disabled'
        } else if (name === 'catchalways') {
            ensure(args.length <= 1 && (!args.length || ['on', 'off'].includes(args[0])), 'Usage: catchalways [on|off]')
            const enabled = args[0] !== 'off'
            setGmCatchGuaranteed(c, enabled)
            result = enabled
                ? 'Guaranteed subsequent legal catches for this connection only; reconnect resets to probability'
                : 'Session catch override disabled; subsequent catches use probability'
        } else if (name === 'duelsp') {
            count(1)
            const filled = fillArenaHandSp(c, args[0])
            result = `Arena hand pet ${filled.config} (${filled.uuid}) energy filled to ${filled.sp}`
        } else if (name === 'finishwait') {
            const kind = args[0]?.toLowerCase() ?? 'all'
            ensure(
                args.length <= 1 && ['all', ...homeWaitKinds].includes(kind),
                'Usage: finishwait [all|hatch|production|farm]',
            )
            result = homeWaitsMessage(finishHomeWaits(c, kind === 'all' ? undefined : [kind]))
        } else if (name === 'heal') {
            count(0)
            for (const hero of c.state.player.heros_info.heros) {
                const max = heroBattleLimits(heroModules(c.tables, c.state, hero))
                const battle = c.state.player.heros_info.battle_infos.find((b) => b.hero_id === hero.guid)
                if (battle) {
                    Object.assign(battle, { hp: max.hp, sp: max.sp, alive_state: 0 })
                    observeAcceptedHeroVitals(c.state, hero.guid, battle, 'accepted-gm-heal', c.now)
                }
            }
            syncBattle({ ...c, push: c.pushBefore })
            result = 'Owned heroes healed'
        } else if (name === 'tp' || name === 'teleport') {
            count(1)
            const point = c.tables.find('world_borthpos', integer(args[0], 0xffffffff))
            ensure(point, 'Unknown birth point')
            rememberMap(c, point.cityId)
            Object.assign(c.state.world, c.tables.position(point))
            worldSync({ ...c, push: c.pushBefore })
            syncBattle({ ...c, push: c.pushBefore })
            result = `Teleported to ${point.id}`
        } else if (name === 'taskgoal') {
            count(0)
            graphs ??= new TaskGraphs(c.tables)
            const task = currentTask(c.tables, c.state)
            ensure(task, 'No active task')
            const graph = graphs.get(task.task_id),
                node = task.nodes?.[0]
            ensure(node, 'Current task has no active flow')
            const config = graph.nodes.get(node.node_id)
            ensure(config, 'Current task node is unavailable', ErrorCode.GameConfig)
            const conditions = nodeConditions(config),
                index = conditions.findIndex(
                    (condition, i) =>
                        !conditionSatisfied(
                            condition,
                            conditionValue(condition, c.state, {
                                taskId: task.task_id,
                                nodeId: node.node_id,
                                index: i,
                            }),
                        ),
                )
            ensure(index >= 0, 'Current task flow has no incomplete objective')
            const value = conditionTargetValue(conditions[index]),
                key = deliveryKey(c.state, task.task_id, node.node_id, index)
            c.state.taskGoalOverrides ??= {}
            c.state.taskGoalOverrides[key] = value
            node.node_values ??= []
            node.node_values[index] = value
            c.pushBefore('CSProtoTaskSync', taskSnapshot(c.tables, c.state))
            result = `Completed task goal ${task.task_id}/${node.node_id}/${index}`
        } else if (['unlockmaps', 'unlockpoints', 'allpoints'].includes(name)) {
            count(0)
            const { added, points } = unlockCurrentGmWorldPoints(c.tables, c.state)
            if (name === 'unlockmaps') c.state.world.unlockAllMaps = true
            c.pushBefore('CSProtoTaskSync', taskSnapshot(c.tables, c.state))
            c.pushBefore('CSProtoWorldMapPointSync', { u32s: points })
            result =
                name === 'unlockmaps'
                    ? 'Unlocked all world maps and ' + points.length + ' retained/current transfer points'
                    : 'Unlocked ' + added.length + ' current transfer points; total ' + points.length
        } else ensure(false, 'Unknown GM command. ' + help)
        const history = (c.state.gmHistory ??= [])
        history.push({ command: name, args, time: c.now })
        if (history.length > 32) history.splice(0, history.length - 32)
        return result
    }
    const run = (c, commands) =>
        withPetAcquisitionRequest(() => {
            ensure(commands.length > 0 && commands.length <= 32, 'GM batch size must be 1..32')
            markAdminAcquisitionDraft(c.state)
            const results = commands.map((command) => execute(c, command))
            // The same runner is used by the current offline administrative API.
            settlePetHandbookReports(c.tables, c.state)
            c.push('CSProtoGMCommandsSync', { result: Buffer.from(results.join('\n')).toString('base64') })
            return {}
        }, PetAcquisitionSource.GM)
    const runText = (c, text) => {
        const result = run(c, [{ command: Buffer.from(text).toString('base64') }])
        if (text.trim().toLowerCase() === 'help')
            for (const message of gmHelpMessages)
                c.push(
                    'CSProtoChatInfoChange',
                    serverChatNotice(c.tables, c.state, Buffer.from(message).toString('base64'), c.now),
                )
        return result
    }
    return { run, runText }
}
export function registerGM(on, options) {
    const { run, runText } = createGMRunner(options)
    on('GMCommand', (c, r) => run(c, [r]))
    on('GMCommands', (c, r) => run(c, r.cmds ?? []))
    return runText
}
