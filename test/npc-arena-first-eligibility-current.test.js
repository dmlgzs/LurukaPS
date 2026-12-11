import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRewards } from '../src/rewards.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('first-clear eligibility survives defeat and grants the configured first loot only on the first victory', () => {
    const f = npcArenaFixture('duel-first-eligibility-current', 1003)
    const finish = (winner) => {
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.store.transact(f.session.id, 0, (state) => {
            const run = state.combat.npcDuel,
                loser = winner === 1 ? 2 : 1
            run.scores[loser] = 1
            for (const uuid of Object.keys(run.in_fight)) if (run.actors[uuid].camp === loser) delete run.in_fight[uuid]
        })
        f.advance(1000)
        const packets = f.tick(),
            results = f.decode(packets, 'SCProtoKiboDuelArenaResultInfoSync')
        assert.equal(results.length, 2)
        assert.deepEqual(results[0], results[1])
        assert.equal(f.state().multiCampaign.arena_status, 7)
        assert.equal(results[0].result, winner === 1 ? 1 : 2)
        return results[0]
    }
    const restart = () => {
        f.call('MultiCampaignRestart')
        f.ready()
    }
    try {
        const firstLoot = parseRewards(f.duel.firstLoot),
            common = parseRewards(f.duel.commonReward)
        assert(firstLoot.length > 0, 'real1003 first-clear reward makes the loss/no-grant boundary observable')
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        const initialRecords = structuredClone(f.state().kiboDuelRecords)
        assert.equal(finish(2).is_first, true, 'official defeats keep the unclaimed first-clear eligibility')
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, [])
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.pet_exp, [])
        assert.deepEqual(f.state().kiboDuelRecords, initialRecords)

        restart()
        assert.equal(finish(1).is_first, true)
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, [...common, ...firstLoot])
        const completed = structuredClone(f.state().kiboDuelRecords)
        assert(Number(completed[f.duel.id].success_time) > 0)

        restart()
        assert.equal(finish(1).is_first, false)
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, common)
        assert.deepEqual(f.state().kiboDuelRecords, completed)

        restart()
        assert.equal(finish(2).is_first, false)
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, [])
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.pet_exp, [])
        assert.deepEqual(f.state().kiboDuelRecords, completed)
    } finally {
        f.close()
    }
})
