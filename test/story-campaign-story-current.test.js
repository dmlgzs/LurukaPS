// LOCAL current-source compatibility; official fourth-parameter semantics remain TODO.
import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import * as model from '../src/story-campaign-story-receipts.js'
import * as taskModel from '../src/tasks.js'
import { activeFormationManager } from '../src/trial-actors.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables)

function fixture(name, { prewatch = false } = {}) {
    const protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => Math.floor(nowMs / 1000) }),
        wireHp = new Map(),
        wirePhase = new Map()
    let session = {},
        sequence = 1,
        nowMs = 1800000000000
    const call = (name, value = {}) => {
        const row = protocol.byName.get('CSProto' + name)
        const packets = game.dispatch(session, {
            id: row.id,
            seq: sequence++,
            payload: row.req ? protocol.encode(row.req, value) : Buffer.alloc(0),
        })
        // Consume the actual phase/base and current-HP packets in order. A
        // native hit reports only this bar's loss, never all remaining bars.
        for (const packet of packets)
            if (packet.id === 10010 || packet.id === 10009)
                for (const info of protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload).infos) {
                    if (packet.id === 10010) {
                        wirePhase.set(info.uuid, info.phase)
                        wireHp.set(info.uuid, info.base_hp)
                    } else if (info.hp !== undefined) wireHp.set(info.uuid, info.hp)
                }
        return packets
    }
    // Coherent independent chapter-entry baseline, installed before the first
    // real login. Derive prerequisites from current tables so a reconnect
    // cannot legitimately reaccept an unfinished prologue and move to102.
    store.login(name, (id, openId) => {
        const s = seedPlayer(tables, id, openId),
            prior = new Set(),
            levels = []
        function visit(taskId) {
            const row = tables.find('task', taskId)
            assert(row, 'missing current prerequisite')
            for (const part of String(row.unlockcondition).split('|')) {
                const [kind, target] = part.split('#').map(Number)
                if (kind === 2004) levels.push(target)
                if (kind === 2007 && !prior.has(target)) {
                    prior.add(target)
                    visit(target)
                }
            }
        }
        visit(106022)
        assert.equal(prior.size, 18)
        assert(!prior.has(106022) && !prior.has(500030))
        s.taskRecords = [...prior].map((task_id) => ({ task_id, count: 1, time: 1 }))
        s.player.basic_info.lv = Math.max(s.player.basic_info.lv, ...levels)
        const graph = new taskModel.TaskGraphs(tables).get(106022),
            finished = new Set(),
            parent = graph.nodes.get(10),
            entrance = tables.find(
                'world_borthpos',
                parent.__type_TaskConditionNodeData.conditionList[0].__type_TaskConditionBaseData.mapData.birthId,
            )
        function predecessor(nodeId) {
            if (nodeId === graph.start) return
            for (const previous of graph.nodes.get(nodeId).prevNodeIdList ?? []) {
                assert(graph.nodes.has(previous))
                if (finished.has(previous)) continue
                finished.add(previous)
                predecessor(previous)
            }
        }
        predecessor(10)
        assert.equal(entrance.id, 10054)
        Object.assign(s.world, tables.position(entrance))
        s.tasks = [
            {
                task_id: 106022,
                nodes: [taskModel.makeNode(graph, 10, s)],
                finish_nodes: [...finished],
                reward_nodes: [],
                client_trace: true,
            },
        ]
        return s
    })
    call('EnterGame', { open_id: name })
    if (prewatch) call('SetStoryId', { story_id: 101575, story_type: 0, tag: 0, is_skip: false })
    call('TaskClientBefore', { task_id: 106022, node_id: 10 })
    const state = () => store.load(session.id).state,
        boss = () => Object.values(state().combat.entities).find((row) => row.object_id === 1500000),
        enter = () => {
            call('CampaignCreate', { group_id: 203, difficulty: 1 })
            call('StartDungeonClientOk')
            call('TaskClientBefore', { task_id: 500030, node_id: 2 })
            assert.equal(state().world.map_id, 6214)
            assert.equal(state().worldObjects['6214:1500000'].active, true)
        },
        kill = () => {
            const manager = activeFormationManager(state()),
                source = manager.groups.find((group) => group.id === manager.cur_group).control,
                id = boss().uuid,
                bars = Math.max(
                    1,
                    String(tables.find('enemy', boss().config_id).hpIndex ?? '')
                        .split('|')
                        .filter(Boolean).length,
                )
            assert(boss().hp > 0)
            for (let hit = 0; boss().hp > 0 && hit < bars; hit++) {
                const hp = wireHp.get(id),
                    phase = wirePhase.get(id),
                    before = boss().hp
                assert(Number.isSafeInteger(hp) && hp > 0, 'current client cache has a positive current-bar HP')
                call('BattleInfoReduce', {
                    base_time: String(++nowMs),
                    uint64_dic: [source, id],
                    battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -hp } }],
                })
                assert(boss().hp < before)
                if (boss().hp > 0) {
                    assert.equal(boss().alive_state, 0, 'non-final bar is not a kill')
                    assert(wirePhase.get(id) > phase)
                    assert.equal(state().tasks.find((task) => task.task_id === 500030).nodes[0].node_values[0], 0)
                }
            }
            assert.equal(boss().hp, 0)
            assert.equal(boss().alive_state, 1)
        },
        prepareFinish = () => {
            call('TaskClientCondAfter', { task_id: 500030, node_id: 2, indexes: [0] })
            call('TaskClientAfter', { task_id: 500030, node_id: 2 })
            assert.deepEqual(
                state()
                    .tasks.find((row) => row.task_id === 500030)
                    .nodes.map((row) => row.node_id),
                [3],
            )
        },
        end = (is_skip = false) => call('SetStoryId', { story_id: 101575, story_type: 0, tag: 0, is_skip })
    enter()
    return {
        protocol,
        store,
        game,
        call,
        state,
        boss,
        enter,
        kill,
        prepareFinish,
        end,
        edit: (fn) => store.transact(session.id, 0, fn),
        reload: () => {
            session = {}
            return call('EnterGame', { open_id: name, reconnect: true })
        },
        sql: () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
    }
}
const finishedInternal = (f) => f.state().taskRecords?.find((row) => row.task_id === 500030)?.count ?? 0
const experience = (f) => f.state().player.basic_info.exp

test('LOCAL2506 identical9503 quits abort without this run ending and preserve a declared story victory after it', () => {
    const f = fixture('calamity-quit-completion-boundary', { prewatch: true })
    const quit = () => {
        const oldMap = f.state().world.map_id
        const frames = f.call('CampaignQuit')
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const released = frames.filter((p) => p.id === 9505).map(decode)
        assert.deepEqual(
            released.map((s) => s.status),
            [1],
        )
        assert.equal(released[0].star, 0)
        assert.equal(released[0].cur_scene_id, oldMap)
        const quit = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 6)
        const cut = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
        assert(quit > frames.findIndex((p) => p.id === 9505) && cut > quit)
        assert.equal(decode(frames[quit]).map_id, oldMap)
        const restore = frames.slice(quit + 1, cut)
        assert(restore.some((p) => p.id === 5008 && decode(p).heros_info?.heros?.length))
        assert(restore.some((p) => p.id === 10009 && decode(p).infos.some((r) => r.reason === 0)))
    }
    try {
        const initial = experience(f),
            firstInstance = f.state().storyCampaign.instance_id
        assert(f.state().storyIds.includes(101575), 'an old watched-story flag already exists')
        assert.equal(f.state().storyCampaign.story_victory_receipt, undefined)
        quit()
        assert.equal(f.state().storyCampaign, undefined)
        assert.equal(f.state().storyCampaignClears?.[10022], undefined)
        assert.equal(experience(f), initial)
        let parent = f
            .state()
            .tasks.find((row) => row.task_id === 106022)
            .nodes.find((node) => node.node_id === 10)
        assert.deepEqual(parent.node_values, [0])
        assert.equal(parent.client_before, false)
        assert.equal(
            f.state().tasks.some((row) => row.task_id === 500030),
            false,
        )
        assert.equal(f.state().world.map_id, 100)
        f.call('TaskClientBefore', { task_id: 106022, node_id: 10 })
        f.enter()
        assert.notEqual(f.state().storyCampaign.instance_id, firstInstance)
        assert.equal(f.state().storyCampaign.story_victory_receipt, undefined)
        f.edit((state) => {
            // Same trusted post-battle checkpoint as the captured ending case;
            // this test does not replay AI, attacks or the chapter.
            const target = Object.values(state.combat.entities).find((row) => row.object_id === 1500000)
            target.hp = 1023
            target.alive_state = 0
        })
        f.end()
        assert.equal(f.state().storyCampaign.status, 3, 'victory is earned on6060, before either form of9503')
        assert.equal(f.boss().hp, 1023)
        const earned = experience(f)
        assert.equal(earned, initial + tables.find('dungeon', 10022).userExp)
        quit()
        assert.equal(f.state().storyCampaign, undefined)
        assert.equal(f.state().storyCampaignClears[10022].count, 1)
        assert.equal(experience(f), earned)
        assert.equal(model.verifiedStoryCampaignStoryClear(tables, f.state(), 10022), true)
        parent = f
            .state()
            .tasks.find((row) => row.task_id === 106022)
            .nodes.find((node) => node.node_id === 10)
        assert.deepEqual(parent.node_values, [1])
        assert.equal(finishedInternal(f), 0)
    } finally {
        f.store.close()
    }
})

test('current captured101575 ending and9503 exit earn the declared story victory with the protected boss alive and no fabricated task finish', () => {
    const f = fixture('captured-calamity-story-only'),
        original = f.protocol.encode
    try {
        f.call('TrialGroupChange', { open: true, trial_id: 621401 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('TryCreateWorldObj', { objs: [f.boss().uuid] })
        f.call('TrialGroupChange', { open: true, trial_id: 621402 })
        f.edit((s) => {
            // Trusted current accepted post-battle checkpoint from the real
            // capture: native story protection retained1023 HP, not a death.
            const target = Object.values(s.combat.entities).find((e) => e.object_id === 1500000)
            target.hp = 1023
            target.alive_state = 0
        })
        assert.equal(finishedInternal(f), 0)
        assert.equal(f.state().tasks.find((t) => t.task_id === 500030).nodes[0].node_values[0], 0)
        const before = f.state(),
            disk = f.sql(),
            exp = experience(f),
            response = f.protocol.byName.get('CSProtoCampaignInfoSync').rsp,
            ending = { story_id: 101575, story_type: 0, tag: 0, is_skip: false, param: 3 }
        f.protocol.encode = function (name, ...args) {
            if (name === response) throw Error('captured-story-victory-codec')
            return original.call(this, name, ...args)
        }
        assert.throws(() => f.call('SetStoryId', ending), /captured-story-victory-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), disk)
        f.protocol.encode = original
        const accepted = f.call('SetStoryId', ending)
        assert(accepted.some((p) => p.id === 6060))
        assert.equal(f.state().storyCampaign.status, 3)
        assert.equal(f.boss().hp, 1023)
        assert.equal(f.boss().alive_state, 0)
        assert.equal(finishedInternal(f), 0, 'dungeon task completion is not invented to satisfy the story victory')
        assert.equal(f.state().storyCampaignClears[10022].story_proof.kind, 2506)
        assert.equal(experience(f), exp + tables.find('dungeon', 10022).userExp)
        f.call('SetStoryId', { story_id: 101576, story_type: 0, tag: 0, is_skip: true, param: 2 })
        f.call('ClientBehaviourRecord', { key: 1004, args: [101576, 1] })
        f.call('SetStoryId', { story_id: 101577, story_type: 3, tag: 0, is_skip: true, param: 1 })
        f.call('ClientBehaviourRecord', { key: 1004, args: [101577, 1] })
        f.call('CampaignQuit')
        f.call('TrialGroupChange', { open: false, trial_id: 0 })
        assert.equal(f.state().storyCampaign, undefined)
        assert.equal(
            f.state().tasks.some((t) => t.task_id === 500030),
            false,
        )
        assert.equal(finishedInternal(f), 0)
        assert.equal(taskModel.hasVerifiedTaskDungeonClear(tables, f.state(), 10022), true)
        assert.equal(f.state().tasks.find((t) => t.task_id === 106022).nodes[0].node_values[0], 1)
        const earned = experience(f)
        f.call('SetStoryId', ending)
        assert.equal(f.state().storyCampaignClears[10022].count, 1)
        assert.equal(experience(f), earned)
        f.call('TaskClientCondAfter', { task_id: 106022, node_id: 10, indexes: [0] })
        assert.equal(f.state().tasks.find((t) => t.task_id === 106022).nodes[0].client_cond_after[0], true)
    } finally {
        f.protocol.encode = original
        f.store.close()
    }
})

test('LOCAL2506 actual task completion commits before ending6060, then earns one typed clear and parent12017 proof', () => {
    const f = fixture('candidate-story2506-task-first')
    try {
        f.call('TrialGroupChange', { open: true, trial_id: 621401 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('TryCreateWorldObj', { objs: [f.boss().uuid] })
        f.call('TrialGroupChange', { open: true, trial_id: 621402 })
        assert.equal(f.state().trialGroup.current_group_id, 621402)
        assert.equal(f.state().trialGroup.task_id, 106022)
        f.kill()
        f.prepareFinish()
        const before = experience(f)
        f.call('TaskFinish', { u32: 500030 })
        assert.equal(finishedInternal(f), 1)
        assert.equal(f.state().storyCampaign.status, 2)
        assert.equal(f.state().storyCampaign.story_victory_receipt, undefined)
        assert.equal(f.state().storyCampaignClears?.[10022], undefined)
        f.end()
        assert.equal(f.state().storyCampaign.status, 3)
        assert.equal(experience(f), before + tables.find('dungeon', 10022).userExp)
        const clear = f.state().storyCampaignClears[10022]
        assert.equal(clear.task_proof, undefined)
        assert.equal(clear.story_proof.kind, 2506)
        assert.deepEqual(clear.story_proof.task_ids, [500030])
        assert.equal(taskModel.hasVerifiedTaskDungeonClear(tables, f.state(), 10022), true)
        for (let i = 0; i < 2; i++) {
            f.end()
            f.call('EndDungeonScene', { result: 3 })
        }
        assert.equal(f.state().storyCampaignClears[10022].count, 1)
        assert.equal(experience(f), before + tables.find('dungeon', 10022).userExp)
        f.call('CampaignQuit')
        assert.equal(f.state().storyCampaign, undefined)
        assert.equal(taskModel.hasVerifiedTaskDungeonClear(tables, f.state(), 10022), true)
        f.call('TaskClientCondAfter', { task_id: 106022, node_id: 10, indexes: [0] })
        assert.equal(f.state().tasks.find((row) => row.task_id === 106022).nodes[0].client_cond_after[0], true)
    } finally {
        f.store.close()
    }
})

test('LOCAL2506 actual ending6060 victory survives reconnect while its auxiliary task is pending; skip is completion metadata', () => {
    const f = fixture('candidate-story2506-story-first')
    try {
        f.kill()
        // Deliberate protocol-level skip vector. The current101575 UI itself
        // disables skipping; this does not claim that UI offers a skip button.
        f.end(true)
        const receipt = f.state().storyCampaign.story_victory_receipt
        assert.equal(receipt.is_skip, true)
        assert.equal(f.state().storyWatches['101575:0:0'].full_watch, false)
        assert.equal(f.state().storyCampaign.status, 3, 'declared story victory does not require auxiliary TaskFinish')
        assert.equal(finishedInternal(f), 0)
        const earned = experience(f)
        f.reload()
        assert.deepEqual(f.state().storyCampaign.story_victory_receipt, receipt)
        assert.equal(f.state().world.map_id, 6214)
        assert.equal(f.boss().hp, 0)
        f.prepareFinish()
        f.call('TaskFinish', { u32: 500030 })
        assert.equal(f.state().storyCampaign.status, 3)
        assert.equal(f.state().storyCampaignClears[10022].story_proof.receipt.is_skip, true)
        assert.equal(experience(f), earned)
    } finally {
        f.store.close()
    }
})

test('LOCAL2506 global old watches do not create a receipt in either the first or next active instance', () => {
    const f = fixture('candidate-story2506-old-watch', { prewatch: true })
    try {
        assert(f.state().storyIds.includes(101575))
        assert.equal(f.state().storyCampaign.story_victory_receipt, undefined)
        f.kill()
        f.prepareFinish()
        f.call('TaskFinish', { u32: 500030 })
        assert.equal(f.state().storyCampaign.status, 2)
        f.end()
        const first = f.state().storyCampaign.story_victory_receipt.scope.instance_id,
            earned = experience(f)
        f.call('CampaignQuit')
        f.enter()
        assert.notEqual(f.state().storyCampaign.instance_id, first)
        assert.equal(f.state().storyCampaign.story_victory_receipt, undefined)
        f.kill()
        f.prepareFinish()
        f.call('TaskFinish', { u32: 500030 })
        assert.equal(f.state().storyCampaign.status, 2)
        f.end()
        assert.equal(f.state().storyCampaign.status, 3)
        assert.equal(experience(f), earned, 'existing first-clear experience must not be granted again')
        assert.notEqual(f.state().storyCampaignClears[10022].story_proof.receipt.scope.instance_id, first)
    } finally {
        f.store.close()
    }
})

test('LOCAL2506 wrong story/type/tag cannot issue a receipt, unsupported shapes close, copied scope is rejected', () => {
    const f = fixture('candidate-story2506-scope')
    try {
        for (const value of [
            { story_id: 101573, story_type: 0, tag: 0 },
            { story_id: 101575, story_type: 1, tag: 0 },
            { story_id: 101575, story_type: 0, tag: 1 },
        ]) {
            f.call('SetStoryId', value)
            assert.equal(f.state().storyCampaign.story_victory_receipt, undefined)
        }
        const original = tables.find('dungeon', 10022)
        for (const condition of ['2506#101575#1#1', '2506#101575#0#2', '2506#101575#0#1#1']) {
            const view = {
                get: tables.get.bind(tables),
                find: (name, id) =>
                    name === 'dungeon' && id === original.id
                        ? { ...original, victoryCondition: condition }
                        : tables.find(name, id),
            }
            assert.throws(
                () => model.storyCampaignStoryRule(view, original.id),
                (error) => error.code === ErrorCode.FunctionClosed,
            )
        }
        assert.equal(tables.get('dungeon_task').find((row) => row.dungeonId === original.id).autoExit, 0)
        const autoExitView = {
            find: tables.find.bind(tables),
            get: (name) =>
                name === 'dungeon_task'
                    ? tables.get(name).map((row) => (row.dungeonId === original.id ? { ...row, autoExit: 1 } : row))
                    : tables.get(name),
        }
        assert.throws(
            () => model.storyCampaignStoryRule(autoExitView, original.id),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        f.end()
        // Explicit corruption negative only, never a successful receipt setup.
        f.edit((s) => {
            s.storyCampaign.story_victory_receipt.scope.instance_id++
        })
        const before = f.state()
        assert.throws(
            () => f.end(),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), before)
    } finally {
        f.store.close()
    }
})

test('CANDIDATE6060 campaign-sync codec failure rolls back actual watch, scoped receipt, clear and experience', () => {
    const f = fixture('candidate-story2506-story-codec'),
        original = f.protocol.encode
    try {
        f.kill()
        f.prepareFinish()
        f.call('TaskFinish', { u32: 500030 })
        const before = f.state(),
            sql = f.sql(),
            response = f.protocol.byName.get('CSProtoCampaignInfoSync').rsp
        f.protocol.encode = function (name, ...args) {
            if (name === response) throw Error('candidate-story-clear-codec')
            return original.call(this, name, ...args)
        }
        assert.throws(() => f.end(), /candidate-story-clear-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), sql)
        f.protocol.encode = original
        f.end()
        assert.equal(f.state().storyCampaign.status, 3)
    } finally {
        f.protocol.encode = original
        f.store.close()
    }
})

test('LOCAL2506 late auxiliaryTask ACK codec failure retains the legitimate earned story receipt and can retry', () => {
    const f = fixture('candidate-story2506-task-codec'),
        original = f.protocol.encode
    try {
        f.kill()
        f.end()
        assert.equal(f.state().storyCampaign.status, 3)
        assert.equal(finishedInternal(f), 0)
        f.prepareFinish()
        const before = f.state(),
            sql = f.sql(),
            response = f.protocol.byName.get('CSProtoTaskFinish').rsp
        f.protocol.encode = function (name, ...args) {
            if (name === response) throw Error('candidate-final-task-codec')
            return original.call(this, name, ...args)
        }
        assert.throws(() => f.call('TaskFinish', { u32: 500030 }), /candidate-final-task-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), sql)
        f.protocol.encode = original
        f.call('TaskFinish', { u32: 500030 })
        assert.equal(f.state().storyCampaign.status, 3)
        f.reload()
        assert.equal(taskModel.hasVerifiedTaskDungeonClear(tables, f.state(), 10022), true)
    } finally {
        f.protocol.encode = original
        f.store.close()
    }
})
