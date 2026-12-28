import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'

test('natural current NPC end states drive exact alive-count win/loss goals once with atomic result notification', () => {
    const f = petModelFixture('npc-end-alive-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        arena = () => state().combat.npcDuel,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let now = 1800000000,
        ids
    f.game.clock = () => now
    try {
        assert(
            [5020008, 5020009, 5020010].every((id) => achievementCatalogue(f.tables).rules.get(id).supported),
            'current KiboDuelEndWithAlive goals must share the finish engine',
        )
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((p) => p.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            ids = s.pets.filter((p) => !old.has(p.guid)).map((p) => p.guid)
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
        const late = (remaining, win) => {
            now = Math.ceil(arena().end_at) - 1
            f.store.transact(f.session.id, now, (s) => {
                const run = s.combat.npcDuel,
                    own = Object.values(run.actors)
                        .filter((a) => a.camp === 1)
                        .sort((a, b) => a.slot - b.slot)
                assert.equal(own.length, 8)
                run.scores = win ? { 1: 100, 2: 75 } : { 1: 75, 2: 100 }
                run.score_at = now
                for (let index = 0; index < own.length; index++) {
                    const actor = own[index],
                        entity = s.combat.entities[actor.uuid]
                    entity.hp = index < remaining ? actor.max_hp : 0
                    entity.alive_state = entity.hp > 0 ? 0 : 1
                    if (entity.hp === 0) {
                        run.dead[actor.uuid] = now - 1
                        delete run.in_fight[actor.uuid]
                    }
                }
            })
            now = Math.ceil(arena().end_at)
        }
        enter()
        assert.equal(state().npcDuelEndProgress, undefined, 'entry and lineup alone are not end-state history')
        late(8, true)
        const before = structuredClone(state()),
            disk = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === notice && value.achievements.some((a) => a.id === 5020008 && a.count[0] === 1)) {
                intercepted = true
                throw Error('npc-end-alive-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.game.tickArena(f.session.id, f.session), /npc-end-alive-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        const result = f.game.tickArena(f.session.id, f.session)
        assert.equal(arena().result.result, 1)
        assert.equal(state().npcDuelEndProgress.counts['1:8'], '1')
        assert.equal(state().achievements.entries[5020008].value, 1)
        assert(BigInt(state().achievements.entries[5020008].finishTime) > 0n)
        assert.equal(state().achievements.entries[5020009]?.finishTime ?? 0, 0)
        assert(result.some((packet) => packet.id === 9900))
        const revision = state().npcDuelEndProgress.revision
        f.game.tickArena(f.session.id, f.session)
        assert.equal(state().npcDuelEndProgress.revision, revision)
        f.call('MultiCampaignQuit')
        enter()
        late(1, true)
        f.game.tickArena(f.session.id, f.session)
        assert.equal(arena().result.result, 1)
        assert.equal(state().npcDuelEndProgress.counts['1:1'], '1')
        assert.equal(state().achievements.entries[5020009].value, 1)
        f.call('MultiCampaignQuit')
        enter()
        late(4, false)
        f.game.tickArena(f.session.id, f.session)
        assert.equal(arena().result.result, 2)
        assert.equal(state().npcDuelEndProgress.counts['2:4'], '1')
        assert.equal(
            state().achievements.entries[5020010].value,
            1,
            'one matching loss satisfies its OR; selector2 is not a target of2 matches',
        )
        f.call('MultiCampaignQuit')
        enter()
        const prior = structuredClone(state().npcDuelEndProgress)
        f.call('MultiCampaignQuit')
        assert.deepEqual(state().npcDuelEndProgress, prior, 'active surrender is not a natural end-state')
        for (const id of [5020008, 5020009, 5020010]) {
            f.call('AchievementReward', { u32: id })
            assert(state().achievements.entries[id].claimed)
        }
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(state().npcDuelEndProgress, prior)
        assert([5020008, 5020009, 5020010].every((id) => state().achievements.entries[id].claimed))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
