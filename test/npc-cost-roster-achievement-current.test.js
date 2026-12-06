import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'

test('eight original one-cost roster pets count only at a natural NPC result, independently of arena template costs or old victories', () => {
    const f = petModelFixture('npc-one-cost-roster'),
        encode = f.protocol.encode,
        state = () => f.state(),
        run = () => state().combat.npcDuel,
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        goal = 5020014
    let now = 1800000000,
        ids,
        expensive
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '15064 must use the shared finish engine')
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((p) => p.guid))
            grantRewards(f.tables, s, [
                { itemtype: 5, itemid: 500020, itemnum: 8 },
                { itemtype: 5, itemid: 500023, itemnum: 1 },
            ])
            ids = s.pets.filter((p) => !old.has(p.guid) && p.config_id === 500020).map((p) => p.guid)
            expensive = s.pets.find((p) => !old.has(p.guid) && p.config_id === 500023).guid
            s.npcDuelEndProgress = { version: 1, revision: 1, counts: { '1:8': '2' } }
        })
        assert.equal(state().achievements.entries[goal]?.finishTime ?? 0, 0)
        const enter = (members) => {
            f.call('KiboDuelGetGroup', { u32: 2001 })
            const group = {
                ...structuredClone(state().kiboDuelGroups[0]),
                slot: 1,
                duel_id: 2001,
                pet_guids: members.map((id) => ({ id, is_trial: false })),
            }
            f.call('KiboDuelGroupChange', { type: 6, group })
            f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
            f.call('MultiCampaignCreate', { dungeon_id: f.tables.find('kibo_duel', 2001).dungeonId })
            f.call('MultiCampaignPlayerLoaded')
            f.call('MultiCampaignPlayerLoadFinish')
            f.call('KiboDuelArenaFirstConfirmReq')
            now = Math.ceil(run().intro_until)
            f.game.tickArena(f.session.id, f.session)
            assert.equal(state().multiCampaign.arena_status, 4)
        }
        const lateLoss = () => {
            now = Math.ceil(run().end_at) - 1
            f.store.transact(f.session.id, now, (s) => {
                s.combat.npcDuel.scores = { 1: 75, 2: 100 }
                s.combat.npcDuel.score_at = now
            })
            now = Math.ceil(run().end_at)
        }
        enter([...ids.slice(0, 7), expensive])
        const badCard = run().team_elements.roster.find((r) => r.source_guid === expensive)
        assert.equal(badCard.original_cost, 2)
        const arenaTemplate = f.tables.find('template_value', f.tables.find('pet', 500023).kiboArenaBaseTemplateID)
        assert(arenaTemplate.baseAttribute.split('|').includes('304#1'))
        lateLoss()
        f.game.tickArena(f.session.id, f.session)
        assert.equal(run().endAliveReceipt.oneCostRoster.matched, false)
        assert.equal(
            state().achievements.entries[goal]?.finishTime ?? 0,
            0,
            'arena template1 is not original formation cost1',
        )
        f.call('MultiCampaignQuit')
        enter(ids)
        assert(run().team_elements.roster.every((r) => r.original_cost === 1))
        f.call('MultiCampaignQuit')
        assert.notEqual(state().npcDuelEndProgress.oneCostRoster, true, 'surrender is not natural completion')
        enter(ids)
        assert.equal(state().achievements.entries[goal]?.finishTime ?? 0, 0, 'entry alone does not earn the goal')
        lateLoss()
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((a) => a.id === goal && a.count[0] === 1)) {
                intercepted = true
                throw Error('npc-cost-roster-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.game.tickArena(f.session.id, f.session), /npc-cost-roster-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = f.game.tickArena(f.session.id, f.session),
            notice = packets.find(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((a) => a.id === goal),
            )
        assert(notice)
        assert.equal(run().result.result, 2, 'completion does not add an unstated victory requirement')
        assert.equal(run().endAliveReceipt.oneCostRoster.matched, true)
        assert.equal(state().npcDuelEndProgress.oneCostRoster, true)
        assert.equal(state().achievements.entries[goal].value, 1)
        assert(state().achievements.entries[goal].finishTime > 0)
        assert.equal(JSON.parse(disk().state).npcDuelEndProgress.oneCostRoster, true)
        const revision = state().npcDuelEndProgress.revision
        f.game.tickArena(f.session.id, f.session)
        assert.equal(state().npcDuelEndProgress.revision, revision)
        f.call('MultiCampaignQuit')
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().npcDuelEndProgress.oneCostRoster, true)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
