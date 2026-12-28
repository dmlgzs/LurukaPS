import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { petModelEligibility } from '../src/pet-model-eligibility.js'
import { achievementLedger, achievementPoints } from '../src/achievements.js'
import { forkNpcArenaRuntime } from '../src/npc-kibo-service.js'
import {
    recordNpcRosterElementCompletion,
    npcRosterElementMode,
    npcRosterElementValue,
} from '../src/npc-duel-roster-progress.js'

test('real NPC admission counts full same or distinct-element carried rosters on natural outcomes once with atomic timer notification', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-npc-element-goals-')), 'private.sqlite'),
        name = 'npc-roster-element-current'
    let f = petModelFixture(name, file),
        now = 1800000000
    f.game.clock = () => now
    const goals = ['15060#1', '15060#2'].map((condition) =>
            f.tables.get('achievement').find((r) => r.finishCondition === condition),
        ),
        value = (goal) => achievementLedger(f.state()).entries[goal.id]?.value ?? 0,
        group = () => f.state().combat.npcDuel,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert(goals.every(Boolean))
        const initialPoints = achievementPoints(f.tables, f.state())
        const eligible = f.tables
                .get('pet')
                .filter(
                    (r) =>
                        r.isSpecial !== 1 &&
                        /^[1-9][0-9]*$/.test(String(r.element)) &&
                        petModelEligibility(f.tables, r.id).eligible &&
                        Number(r.kiboArenaBaseTemplateID) > 0,
                ),
            byElement = new Map(eligible.map((r) => [r.element, r])),
            different = [...byElement.values()].slice(0, 8)
        assert.equal(different.length, 8)
        let sameIds, differentIds
        f.store.transact(f.session.id, now, (state) => {
            state.tasks = []
            state.player.basic_info.lv = 70
            state.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const before = new Set(state.pets.map((p) => p.guid))
            grantRewards(f.tables, state, [{ itemtype: 5, itemid: different[0].id, itemnum: 8 }])
            sameIds = state.pets.filter((p) => !before.has(p.guid)).map((p) => p.guid)
            const next = new Set(state.pets.map((p) => p.guid))
            grantRewards(
                f.tables,
                state,
                different.map((r) => ({ itemtype: 5, itemid: r.id, itemnum: 1 })),
            )
            differentIds = state.pets.filter((p) => !next.has(p.guid)).map((p) => p.guid)
        })
        const enter = (ids) => {
                f.call('KiboDuelGetGroup', { u32: 2001 })
                const formation = {
                    ...structuredClone(f.state().kiboDuelGroups[0]),
                    slot: 1,
                    duel_id: 2001,
                    pet_guids: ids.map((id) => ({ id, is_trial: false })),
                }
                f.call('KiboDuelGroupChange', { type: 6, group: formation })
                f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
                f.call('MultiCampaignCreate', { dungeon_id: f.tables.find('kibo_duel', 2001).dungeonId })
                f.call('MultiCampaignPlayerLoaded')
                f.call('MultiCampaignPlayerLoadFinish')
                f.call('KiboDuelArenaFirstConfirmReq')
                assert.equal(f.state().multiCampaign.arena_status, 6)
                now = Math.ceil(group().intro_until)
                f.game.tickArena(f.session.id, f.session)
                assert.equal(f.state().multiCampaign.arena_status, 4)
                assert.equal(Object.values(group().actors).filter((r) => r.camp === 1).length, 8)
            },
            terminal = (win) => {
                now++
                f.game.tickArena(f.session.id, f.session)
                f.store.transact(
                    f.session.id,
                    now,
                    (state) => {
                        state.combat.npcDuel = {
                            ...state.combat.npcDuel,
                            scores: win ? { 1: 1000, 2: 875 } : { 1: 875, 2: 1000 },
                        }
                    },
                    { defer: true, fork: forkNpcArenaRuntime },
                )
                now = Math.ceil(group().end_at)
            }
        enter(sameIds)
        assert.equal(value(goals[0]), 0, 'a saved roster and real start alone are not a completed match')
        terminal(false)
        const active = f.state(),
            oldRun = structuredClone(active),
            future = structuredClone(active),
            broken = structuredClone(active),
            quitter = structuredClone(active),
            context = (state) => ({ state, tables: f.tables, now, arena_now_ms: now * 1000 }),
            duel = f.tables.find('kibo_duel', 2001),
            loss = { result: 2, reason: 2 }
        delete oldRun.combat.npcDuel.team_elements
        const oldBefore = structuredClone(oldRun)
        assert.equal(recordNpcRosterElementCompletion(context(oldRun), duel, loss), false)
        assert.deepEqual(oldRun, oldBefore, 'old rosters do not gain a fabricated entry element snapshot')
        future.npcDuelRosterProgress = { version: 2, future: true }
        const futureBefore = structuredClone(future)
        assert.equal(recordNpcRosterElementCompletion(context(future), duel, loss), false)
        assert.equal(npcRosterElementValue(f.tables, future, [15060, 1]), null)
        assert.deepEqual(future, futureBefore)
        broken.combat.npcDuel.team_elements.roster[0] = null
        assert.equal(recordNpcRosterElementCompletion(context(broken), duel, loss), false)
        assert.equal(recordNpcRosterElementCompletion(context(quitter), duel, { result: 2, reason: 3 }), false)
        assert.deepEqual(quitter, active, 'voluntary exit is not a completed natural participation')
        assert.equal(
            npcRosterElementMode([...Array.from({ length: 7 }, () => [1, 2]), [2, 3]]),
            1,
            'dual elements retain their shared element',
        )
        assert.equal(
            npcRosterElementMode([[1, 2], [2], [3], [4], [5], [6], [7], [8]]),
            0,
            'different primary elements alone do not prove disjoint complete element sets',
        )
        assert.deepEqual(f.state(), active)
        const lossPackets = f.game.tickArena(f.session.id, f.session)
        assert.equal(group().result.result, 2)
        assert.equal(value(goals[0]), 1, 'a natural completed loss is participation, not a required victory')
        assert.equal(value(goals[1]), 0)
        const lossSync = lossPackets.find((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(lossSync)
        assert(
            f.protocol
                .decode(f.protocol.byName.get('CSProtoAchievementSync').rsp, lossSync.payload)
                .achievements.some((r) => r.id === goals[0].id),
        )
        f.call('MultiCampaignQuit')
        enter(differentIds)
        terminal(true)
        const before = f.state(),
            disk = sql(),
            encode = f.protocol.encode,
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('npc-elements-goal-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.game.tickArena(f.session.id, f.session), /npc-elements-goal-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.game.tickArena(f.session.id, f.session)
        assert.equal(group().result.result, 1)
        assert.equal(value(goals[1]), 1)
        assert(packets.some((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id))
        assert(
            packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id) <
                packets.findIndex((p) => p.id === f.protocol.byName.get('SCProtoKiboDuelArenaResultInfoSync').id),
        )
        assert(achievementPoints(f.tables, f.state()) >= initialPoints + goals.reduce((n, r) => n + r.achPoint, 0))
        const history = structuredClone(f.state().npcDuelRosterProgress)
        f.game.tickArena(f.session.id, f.session)
        f.call('GetRechargePopupData')
        assert.deepEqual(f.state().npcDuelRosterProgress, history)
        for (const goal of goals) {
            f.call('AchievementReward', { u32: goal.id })
            f.call('AchievementReward', { u32: goal.id })
        }
        const completed = goals.map((r) => structuredClone(achievementLedger(f.state()).entries[r.id]))
        f.call('MultiCampaignQuit')
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(f.state().npcDuelRosterProgress, history)
        assert.deepEqual(
            goals.map((r) => achievementLedger(f.state()).entries[r.id]),
            completed,
        )
    } finally {
        f.store.close()
    }
})
