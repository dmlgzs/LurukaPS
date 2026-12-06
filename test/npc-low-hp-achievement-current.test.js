import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'
import { recordNpcEndAlive } from '../src/npc-end-alive-progress.js'

test('natural NPC low-HP victory checks every admitted pet against its current maximum before rewards', () => {
    const f = petModelFixture('npc-low-hp-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        arena = () => state().combat.npcDuel,
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let now = 1800000000,
        ids
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(5020019).supported, '15069 must use the shared finish engine')
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((p) => p.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            ids = s.pets.filter((p) => !old.has(p.guid)).map((p) => p.guid)
            // Existing alive-count facts cannot reconstruct old HP percentages.
            s.npcDuelEndProgress = { version: 1, revision: 1, counts: { '1:8': '1' } }
        })
        const enter = () => {
            f.call('KiboDuelGetGroup', { u32: 2001 })
            const group = {
                ...structuredClone(state().kiboDuelGroups[0]),
                slot: 1,
                duel_id: 2001,
                pet_guids: ids.map((id) => ({ id, is_trial: false })),
            }
            f.call('KiboDuelGroupChange', { type: 6, group })
            f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
            f.call('MultiCampaignCreate', { dungeon_id: f.tables.find('kibo_duel', 2001).dungeonId })
            f.call('MultiCampaignPlayerLoaded')
            f.call('MultiCampaignPlayerLoadFinish')
            f.call('KiboDuelArenaFirstConfirmReq')
            now = Math.ceil(arena().intro_until)
            f.game.tickArena(f.session.id, f.session)
            assert.equal(state().multiCampaign.arena_status, 4)
        }
        const late = (oneAbove) => {
            now = Math.ceil(arena().end_at) - 1
            f.store.transact(f.session.id, now, (s) => {
                const run = s.combat.npcDuel,
                    own = Object.values(run.actors).filter((a) => a.camp === 1)
                assert.equal(own.length, 8)
                run.scores = { 1: 100, 2: 75 }
                run.score_at = now
                own.forEach((actor, index) => {
                    const entity = s.combat.entities[actor.uuid],
                        currentMax = actor.max_hp * 10
                    assert(currentMax <= 0xffffffff)
                    // A late-battle accepted-property checkpoint. Entry max_hp
                    // deliberately differs: using it would reject this exact10%.
                    entity.arena_properties = { 5: { '6:0': currentMax } }
                    entity.hp = oneAbove ? (index === 7 ? actor.max_hp + 1 : 1) : actor.max_hp
                    entity.alive_state = 0
                })
            })
            now = Math.ceil(arena().end_at)
        }
        enter()
        assert.equal(state().achievements.entries[5020019]?.finishTime ?? 0, 0, 'old alive wins are not low-HP history')
        late(true)
        f.game.tickArena(f.session.id, f.session)
        assert.equal(arena().result.result, 1)
        assert.equal(
            state().achievements.entries[5020019]?.finishTime ?? 0,
            0,
            'one pet over10% rejects an otherwise low team average',
        )
        assert.notEqual(state().npcDuelEndProgress.lowHpWin, true)
        f.call('MultiCampaignQuit')
        enter()
        late(false)
        const shared = structuredClone(state())
        shared.sharedTeamRun = { version: 1 }
        recordNpcEndAlive({ tables: f.tables, state: shared, now }, f.tables.find('kibo_duel', 2001), {
            result: 1,
            reason: 2,
        })
        assert.notEqual(
            shared.npcDuelEndProgress.lowHpWin,
            true,
            'the root shared-team marker excludes optional low-HP facts',
        )
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === notice && value.achievements.some((a) => a.id === 5020019 && a.count[0] === 1)) {
                intercepted = true
                throw Error('npc-low-hp-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.game.tickArena(f.session.id, f.session), /npc-low-hp-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.game.tickArena(f.session.id, f.session)
        assert.equal(arena().result.result, 1)
        assert.equal(state().npcDuelEndProgress.lowHpWin, true)
        assert.equal(state().achievements.entries[5020019].value, 1)
        assert(BigInt(state().achievements.entries[5020019].finishTime) > 0n)
        assert.equal(JSON.parse(disk().state).npcDuelEndProgress.lowHpWin, true)
        const prior = structuredClone(state().npcDuelEndProgress)
        f.game.tickArena(f.session.id, f.session)
        assert.deepEqual(state().npcDuelEndProgress, prior)
        f.call('MultiCampaignQuit')
        f.call('AchievementReward', { u32: 5020019 })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[5020019].claimed)
        assert.equal(state().npcDuelEndProgress.lowHpWin, true)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
