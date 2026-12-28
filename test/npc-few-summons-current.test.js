import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'
import { npcEndAliveValue } from '../src/npc-end-alive-progress.js'

test('natural NPC win counts distinct actual pet instances, rejects four and accepts three despite recall/redeploy with atomic achievement delivery', () => {
    const f = petModelFixture('npc-few-summons-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        run = () => state().combat.npcDuel,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let now = 1800000000,
        ids
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(5020018).supported)
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((pet) => pet.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            ids = s.pets.filter((pet) => !old.has(pet.guid)).map((pet) => pet.guid)
            s.npcDuelEndProgress = { version: 1, revision: 1, counts: { '1:8': '1' } }
        })
        const value = () => npcEndAliveValue(f.tables, state(), [15068]),
            enter = () => {
                f.call('KiboDuelGetGroup', { u32: 2001 })
                f.call('KiboDuelGroupChange', {
                    type: 6,
                    group: {
                        ...state().kiboDuelGroups[0],
                        slot: 1,
                        duel_id: 2001,
                        pet_guids: ids.map((id) => ({ id, is_trial: false })),
                    },
                })
                f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
                f.call('MultiCampaignCreate', { dungeon_id: f.tables.find('kibo_duel', 2001).dungeonId })
                f.call('MultiCampaignPlayerLoaded')
                f.call('MultiCampaignPlayerLoadFinish')
                f.call('KiboDuelArenaFirstConfirmReq')
                now = Math.ceil(run().intro_until)
                f.game.tickArena(f.session.id, f.session)
                assert.equal(state().multiCampaign.arena_status, 4)
            },
            summon = (actor, replacement) => {
                now += 20
                f.call('KiboDuelArenaSummonReq', {
                    pet_guid: actor.uuid,
                    source_pet_guid: actor.source_guid,
                    pos: run().positions.selfSummon.pos,
                    angle: actor.angle,
                    replace_kibo_guid: replacement.uuid,
                })
                assert(run().in_fight[actor.uuid])
            },
            deploy = (count) => {
                const actors = Object.values(run().actors).filter((actor) => actor.camp === 1),
                    first = actors.find((actor) => run().in_fight[actor.uuid]),
                    others = actors.filter((actor) => actor !== first)
                assert.equal(
                    new Set(actors.map((actor) => actor.config_id)).size,
                    1,
                    'same species must not collapse different instances',
                )
                let current = first
                for (const actor of others.slice(0, count - 1)) {
                    summon(actor, current)
                    current = actor
                }
                return { first, current }
            },
            finish = () => {
                now = Math.ceil(run().end_at) - 1
                f.store.transact(f.session.id, now, (s) => {
                    s.combat.npcDuel.scores = { 1: 100, 2: 75 }
                    s.combat.npcDuel.score_at = now
                })
                now = Math.ceil(run().end_at)
            }
        assert.equal(value(), 0, 'old alive-count victories do not reconstruct summon counts')
        enter()
        deploy(4)
        finish()
        f.game.tickArena(f.session.id, f.session)
        assert.equal(run().result.result, 1)
        assert.equal(run().endAliveReceipt.fewSummons.count, 4)
        assert.equal(value(), 0)
        f.call('MultiCampaignQuit')
        enter()
        const { first, current } = deploy(3)
        summon(first, current)
        summon(current, first)
        assert.equal(Object.keys(run().noviceEventFacts.deployments).length, 3)
        assert.equal(value(), 0, 'deploying three is insufficient without a natural win')
        finish()
        const before = state(),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, message, ...args) {
            if (type === schema && message.achievements.some((row) => row.id === 5020018 && row.count[0] === 1)) {
                intercepted = true
                throw Error('few-summons-codec')
            }
            return encode.call(this, type, message, ...args)
        }
        assert.throws(() => f.game.tickArena(f.session.id, f.session), /few-summons-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const frames = f.game.tickArena(f.session.id, f.session)
        assert.equal(value(), 1)
        assert.equal(run().endAliveReceipt.fewSummons.count, 3)
        assert.equal(run().endAliveReceipt.fewSummons.sourceGuids.length, 3)
        assert.equal(JSON.parse(sql().state).npcDuelEndProgress.fewSummonsWin, true)
        assert(frames.some((packet) => packet.id === 9900))
        const saved = state().npcDuelEndProgress
        f.game.tickArena(f.session.id, f.session)
        assert.deepEqual(state().npcDuelEndProgress, saved)
        f.call('AchievementReward', { u32: 5020018 })
        assert(state().achievements.entries[5020018].claimed)
        f.call('MultiCampaignQuit')
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(value(), 1)
        assert(state().achievements.entries[5020018].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
