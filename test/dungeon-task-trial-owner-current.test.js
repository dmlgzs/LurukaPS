import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { currentTrialAdmission } from '../src/current-trial-request-policy.js'
import { isRetiredTrialActor } from '../src/trial-actors.js'

test('current scene500001 and its task-controller500002 share the dungeon lifetime while replacing the full configured roster', () => {
    const f = achievementFixture('dungeon-task-trial-owner-current'),
        graphs = new TaskGraphs(f.tables),
        edit = (fn) => f.store.transact(f.session.id, 0, fn),
        sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        trialRequest = { open: true, trial_id: 500002 },
        originalEncode = f.protocol.encode
    try {
        edit((s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20001)))
            s.tasks = [
                {
                    task_id: 106023,
                    nodes: [{ ...makeNode(graphs.get(106023), 5, s), client_before: true }],
                    finish_nodes: [1, 3, 13],
                    reward_nodes: [],
                    start_time: 1800000000,
                    client_trace: true,
                },
            ]
        })
        f.call('CampaignCreate', { group_id: 217, difficulty: 1 })
        const campaign = f.state().storyCampaign
        assert.equal(campaign.dungeon_id, 10069)
        assert.deepEqual(campaign.task_ids, [500001])
        const owned = f.state().player.group_mgrs[0].groups
        f.call('TrialGroupChange', { open: true, trial_id: 500001 })
        const initial = f.state().trialGroup,
            main = initial.heroes[initial.ids.indexOf(199002)],
            removed = initial.heroes.find((hero) => hero.guid !== main.guid)
        assert.equal(initial.task_id, 106023)
        assert.equal(initial.current_source, 'scene')
        assert(removed)
        edit((s) => {
            // Only the current node checkpoint is installed; no earlier story
            // or task completion is fabricated to run an entire chapter.
            const task = s.tasks.find((row) => row.task_id === 500001)
            task.nodes = [{ ...makeNode(graphs.get(500001), 9, s), client_before: true }]
            task.finish_nodes = [2, 12, 3, 13, 4, 5, 6, 7]
            const row = s.player.heros_info.battle_infos.find((hero) => hero.hero_id === main.guid)
            row.hp = Math.max(1, Math.floor(row.hp / 2))
            row.sp = 0
        })
        const admission = currentTrialAdmission(f.tables, f.state(), trialRequest.trial_id)
        assert.equal(admission.source, 'task-controller')
        // Admission remains tied to node9 of the actual internal task. An
        // unrelated task sharing this map cannot inherit the dungeon owner.
        const unbound = f.state()
        unbound.storyCampaign.task_ids = []
        assert.equal(currentTrialAdmission(f.tables, unbound, trialRequest.trial_id).taskId, 500001)
        const before = f.state(),
            disk = sql(),
            hp = before.player.heros_info.battle_infos.find((hero) => hero.hero_id === main.guid)
        assert.throws(() => f.call('TrialGroupChange', { open: true, trial_id: 6207 }), /not admitted/)
        assert.deepEqual(f.state(), before)
        assert.throws(
            () => f.call('TrialGroupChange', { ...trialRequest, trial_heros: [{ id: 199002, pos: 0 }] }),
            /cannot supply/,
        )
        assert.deepEqual(f.state(), before)
        const groupSync = f.protocol.byName.get('CSProtoTrialDatas')
        let intercepted = false
        f.protocol.encode = function (type, ...args) {
            if (type === groupSync.rsp) {
                intercepted = true
                throw Error('dungeon-trial-owner-codec')
            }
            return originalEncode.call(this, type, ...args)
        }
        assert.throws(() => f.call('TrialGroupChange', trialRequest), /dungeon-trial-owner-codec/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), disk)
        f.protocol.encode = originalEncode
        const packets = f.call('TrialGroupChange', trialRequest),
            changed = f.state(),
            active = changed.player.group_mgrs[0].groups.find((row) => row.id === 0),
            payload = decode(packets.find((p) => p.id === groupSync.id))
        assert.equal(changed.trialGroup.task_id, 106023)
        assert.equal(changed.trialGroup.current_group_id, 500002)
        assert.equal(changed.trialGroup.current_source, 'task-controller')
        assert.deepEqual(changed.trialGroup.ids, [199002])
        assert.deepEqual(
            active.heros.map((slot) => slot.hero_id),
            [main.guid],
        )
        assert.deepEqual(
            payload.trial_heros.map((hero) => hero.guid),
            [main.guid],
        )
        assert(isRetiredTrialActor(changed, removed.guid))
        assert(!changed.player.heros_info.battle_infos.some((hero) => hero.hero_id === removed.guid))
        assert.deepEqual(
            changed.player.heros_info.battle_infos.find((hero) => hero.hero_id === main.guid),
            hp,
        )
        assert.deepEqual(changed.tasks, before.tasks)
        assert.deepEqual(changed.storyCampaign, before.storyCampaign)
        assert.deepEqual(changed.player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(changed.pets, before.pets)
        assert.deepEqual(
            changed.player.group_mgrs[0].groups.filter((row) => row.id !== 0),
            owned,
        )
        // TaskTeamChangeControl has no waiting callback; the scene-owned
        // formation must be ready before the response acknowledges the switch.
        assert(packets.findIndex((p) => p.id === groupSync.id) < packets.findIndex((p) => p.id === 5987))
        f.call('TrialGroupChange', trialRequest)
        assert.deepEqual(f.state().trialGroup, changed.trialGroup)
        f.game.dispatch(
            {},
            {
                id: 5001,
                seq: 1,
                payload: f.protocol.encode(f.protocol.byId.get(5001).req, {
                    open_id: 'dungeon-task-trial-owner-current',
                    reconnect: true,
                }),
            },
        )
        assert.equal(f.state().trialGroup.current_group_id, 500002)
        assert.equal(f.state().trialGroup.task_id, 106023)
        edit((s) => {
            const task = s.tasks.find((row) => row.task_id === 500001)
            const graph = graphs.get(500001),
                next = graph.nodes.get(9).nextNodeIdList[0]
            task.nodes = [{ ...makeNode(graph, next, s), client_before: true }]
            task.finish_nodes.push(9)
        })
        assert.equal(currentTrialAdmission(f.tables, f.state(), trialRequest.trial_id), null)
        assert.throws(() => f.call('TrialGroupChange', trialRequest), /not admitted/)
        // Removing the task controller lets the client's temporary-formation
        // stack request the still-admitted scene formation directly.
        f.call('TrialGroupChange', { open: true, trial_id: 500001 })
        assert.equal(f.state().trialGroup.current_group_id, 500001)
        assert.equal(f.state().trialGroup.task_id, 106023)
        assert.equal(f.state().player.group_mgrs[0].groups.find((row) => row.id === 0).heros.length, 2)
        f.call('TrialGroupChange', { open: false, trial_id: 0 })
        assert.equal(f.state().trialGroup, undefined)
        assert.deepEqual(f.state().player.group_mgrs[0].groups, owned)
    } finally {
        f.protocol.encode = originalEncode
        f.store.close()
    }
})
