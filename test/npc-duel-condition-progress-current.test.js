import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'
import { forkNpcArenaRuntime } from '../src/npc-kibo-service.js'
import { npcDuelConditionFacts, npcDuelConditionRule } from '../src/npc-duel-condition-progress.js'

test('NPC entry first wins and natural finishes update real journey/task packets once, including loss rollback and excluding surrender', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        p = new Protocol(cfg.base),
        store = new Store(':memory:')
    let now = 1800000000,
        sequence = 1,
        session = {}
    const game = new Game(p, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 })
    const state = () => store.load(session.id).state
    const sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
    const call = (name, request = {}) => {
        const e = p.byName.get('CSProto' + name)
        assert(e, 'missing current request ' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: sequence++,
            payload: e.req ? p.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    const decoded = (packets, name) => {
        const e = p.byName.get(name)
        return packets.filter((packet) => packet.id === e.id).map((packet) => p.decode(e.rsp, packet.payload))
    }
    const dayJoins = () => state().dailyActive?.day?.counts?.[15071] ?? 0
    const begin = (id) => {
        const duel = tables.find('kibo_duel', id)
        const before = npcDuelConditionFacts(state()),
            oldDay = dayJoins()
        call('KiboDuelGetGroup', { u32: id })
        const formation = structuredClone(state().kiboDuelGroups[0])
        const used = new Set(formation.pet_guids.filter((row) => !row.is_trial).map((row) => row.id))
        const owned = state().pets.filter((pet) => !used.has(pet.guid))
        for (const slot of formation.pet_guids)
            if (slot.id === '0') {
                slot.id = owned.shift().guid
                slot.is_trial = false
            }
        if (!duel.kiboLock && duel.levelType !== 2) formation.slot = 1
        call('KiboDuelGroupChange', { type: 6, group: formation })
        if (formation.slot > 0) call('SetKiboDuelCurGroup', { type: 6, cur_group: formation.slot })
        call('MultiCampaignCreate', { dungeon_id: duel.dungeonId })
        call('MultiCampaignPlayerLoaded')
        call('MultiCampaignPlayerLoadFinish')
        call('KiboDuelArenaFirstConfirmReq')
        assert.equal(state().multiCampaign.arena_status, 6)
        assert.deepEqual(npcDuelConditionFacts(state()), before)
        now = Math.ceil(state().combat.npcDuel.intro_until)
        game.tickArena(session.id, session)
        assert.equal(state().multiCampaign.arena_status, 4)
        assert.deepEqual(npcDuelConditionFacts(state()), before, 'real start is not a completed participation')
        assert.equal(dayJoins(), oldDay, 'NPC daily/weekly source must not count a start')
        assert(!state().combat.npcDuel.active_task_join_recorded)
        return duel
    }
    const terminal = (win) => {
        now++
        game.tickArena(session.id, session)
        // A trusted final-score checkpoint after real current admission. No
        // full battle replay, fabricated damage packet or client result claim.
        store.transact(
            session.id,
            0,
            (s) => {
                s.combat.npcDuel = { ...s.combat.npcDuel, scores: win ? { 1: 1000, 2: 875 } : { 1: 875, 2: 1000 } }
            },
            { defer: true, fork: forkNpcArenaRuntime },
        )
        now = Math.ceil(state().combat.npcDuel.end_at)
    }
    try {
        store.login('npc-condition-current', (id, account) => {
            const saved = seedPlayer(tables, id, account)
            delete saved.starterProfile
            return saved
        })
        call('EnterGame', { open_id: 'npc-condition-current' })
        call('GMCommands', {
            cmds: [500026, 500820, 500244, 500258, 500064, 500037, 500001, 500156].map((id) => ({
                command: Buffer.from(`give 5 ${id} 1`).toString('base64'),
            })),
        })
        const graph = new TaskGraphs(tables).get(400101)
        store.transact(session.id, 0, (s) => {
            // Legitimate retained high-area account and active task leaf; the
            // task's count remains0 and its Before uses the real current RPC.
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [] } }
            for (const id of [1001, 1079]) (s.kiboDuelRecords ??= {})[id] = { id, star: 0, success_time: '1790000000' }
            if (!s.tasks.some((task) => task.task_id === 400101)) {
                const task = acceptTask(graph, s, now, [6])
                task.finish_nodes = [graph.start]
            }
        })
        call('TaskClientBefore', { task_id: 400101, node_id: 6 })
        assert.equal(
            state()
                .tasks.find((task) => task.task_id === 400101)
                .nodes.find((node) => node.node_id === 6).node_values[1],
            0,
        )
        assert.deepEqual(npcDuelConditionFacts(state()), { victories: 0, participations: 0, revision: 0 })
        assert.equal(npcDuelConditionRule([15071, 2, 1]), false)
        assert.equal(npcDuelConditionRule([15071, 4, 1]), false)
        const otherTargets = [5040409, 5040410].map((id) => structuredClone(state().journey.targets[id]))

        // Check surrender while periodic counts are still below their cap.
        begin(1001)
        const initialExitFacts = npcDuelConditionFacts(state()),
            initialExitDay = dayJoins()
        call('KiboDuelSurrender')
        assert.equal(state().combat.npcDuel.result.reason, 3)
        assert(!state().combat.npcDuel.active_task_join_recorded)
        assert(!state().combat.npcDuel.conditionCounterReceipt)
        assert.deepEqual(npcDuelConditionFacts(state()), initialExitFacts)
        assert.equal(dayJoins(), initialExitDay)
        call('MultiCampaignQuit')

        begin(1001)
        terminal(false)
        const borrowed = store.pending.get(session.id).state,
            image = structuredClone(borrowed),
            before = state(),
            beforeSql = sql()
        const encode = p.encode
        let injected = false
        p.encode = function (name, value) {
            if (
                name === p.byName.get('CSProtoTaskSync').rsp &&
                value.tasks?.some(
                    (task) =>
                        task.task_id === 400101 &&
                        task.nodes.some((node) => node.node_id === 6 && node.node_values[1] === 1),
                )
            ) {
                injected = true
                throw Error('npc-finish-task-codec')
            }
            return encode.call(this, name, value)
        }
        try {
            assert.throws(() => game.tickArena(session.id, session), /npc-finish-task-codec/)
        } finally {
            p.encode = encode
        }
        assert(injected, 'natural defeat must sync the real participation condition')
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSql)
        assert.equal(store.pending.get(session.id).state, borrowed)
        assert.deepEqual(borrowed, image)
        const finished = game.tickArena(session.id, session)
        assert.equal(state().combat.npcDuel.result.result, 2)
        assert.deepEqual(npcDuelConditionFacts(state()), { victories: 0, participations: 1, revision: 1 })
        assert(
            decoded(finished, 'CSProtoTaskSync').some((packet) =>
                packet.tasks.some(
                    (task) =>
                        task.task_id === 400101 &&
                        task.nodes.some((node) => node.node_id === 6 && node.node_values[1] === 1),
                ),
            ),
        )
        assert.deepEqual(borrowed, image)
        const after = npcDuelConditionFacts(state())
        now++
        game.tickArena(session.id, session)
        // The old BattleFinish RPC is retired. A current late surrender must
        // preserve an already proven natural result rather than count again.
        call('KiboDuelSurrender')
        assert.deepEqual(npcDuelConditionFacts(state()), after)
        call('MultiCampaignQuit')

        begin(1001)
        terminal(true)
        const firstWin = game.tickArena(session.id, session)
        assert.deepEqual(npcDuelConditionFacts(state()), { victories: 1, participations: 2, revision: 2 })
        assert.equal(state().journey.targets[1520407].value, 1)
        assert.equal(state().journey.targets[1520407].complete, false)
        assert(
            decoded(firstWin, 'SCProtoJourneySync').some((packet) =>
                packet.journey_target.some(
                    (target) => target.target_id === 1520407 && target.target_progress[0].condition_val === 1,
                ),
            ),
        )
        call('MultiCampaignQuit')

        begin(1001)
        terminal(true)
        game.tickArena(session.id, session)
        assert.deepEqual(npcDuelConditionFacts(state()), { victories: 1, participations: 3, revision: 3 })
        call('MultiCampaignQuit')

        assert.equal(tables.find('kibo_duel', 1079).worldSpawnerId, tables.find('kibo_duel', 1001).worldSpawnerId)
        begin(1079)
        terminal(true)
        game.tickArena(session.id, session)
        assert.deepEqual(npcDuelConditionFacts(state()), { victories: 2, participations: 4, revision: 4 })
        assert.deepEqual(Object.keys(state().npcDuelConditionProgress.winsByEntry).sort(), ['1001', '1079'])
        assert.equal(state().journey.targets[1520407].value, 2)
        assert.equal(state().journey.targets[1520407].complete, true)
        call('MultiCampaignQuit')

        const beforeExit = npcDuelConditionFacts(state())
        assert.deepEqual(
            [5040409, 5040410].map((id) => state().journey.targets[id]),
            otherTargets,
        )
        store.flushPending()
        session = {}
        call('EnterGame', { open_id: 'npc-condition-current', reconnect: true })
        assert.deepEqual(npcDuelConditionFacts(state()), beforeExit)
        assert.equal(state().journey.targets[1520407].complete, true)
    } finally {
        store.close()
    }
})
