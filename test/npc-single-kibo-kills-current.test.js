import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'

test('one current NPC pet must own eight accepted kills in one natural match with atomic end achievement', () => {
    const f = petModelFixture('npc-single-kibo-kills-current'),
        state = () => f.state(),
        arena = () => state().combat.npcDuel,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    let now = 1800000000,
        ids
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(5020015).supported, '15065 must use the shared finish engine')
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
        const lastKill = (split) => {
            let source, target
            f.store.transact(f.session.id, now, (s) => {
                const run = s.combat.npcDuel,
                    own = Object.values(run.actors).filter((a) => a.camp === 1),
                    enemies = Object.values(run.actors).filter((a) => a.camp === 2)
                assert.equal(enemies.length, 8)
                source = own.find((a) => run.in_fight[a.uuid]) ?? own[0]
                target = enemies[7]
                // Trusted seven-death/statistics checkpoint; the eighth kill
                // below passes through the ordinary current hurt protocol.
                run.statistics = split
                    ? { [source.uuid]: { kill: 3 }, [own.find((a) => a.uuid !== source.uuid).uuid]: { kill: 4 } }
                    : { [source.uuid]: { kill: 7 } }
                run.scores = { 1: 1000, 2: 125 }
                run.score_at = now
                run.in_fight = {
                    [source.uuid]: { entered_at: now },
                    [target.uuid]: { entered_at: now },
                }
                for (const enemy of enemies.slice(0, 7)) {
                    run.dead[enemy.uuid] = now - 1
                    s.combat.entities[enemy.uuid].hp = 0
                    s.combat.entities[enemy.uuid].alive_state = 1
                }
                s.combat.entities[target.uuid].hp = 1
            })
            f.call('BattleInfoReduce', {
                base_time: String(now * 1000),
                uint64_dic: [source.uuid, target.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 123 } }],
            })
            assert.equal(state().combat.entities[target.uuid].hp, 0)
            assert.equal(arena().statistics[source.uuid].kill, split ? 4 : 8)
            return { source, target }
        }
        enter()
        assert.equal(state().npcSingleKiboKillProgress, undefined)
        lastKill(true)
        f.game.tickArena(f.session.id, f.session)
        assert.equal(arena().result.result, 1)
        assert.equal(state().npcSingleKiboKillProgress.peak, 4, 'team kills cannot be summed into one pet')
        assert.equal(state().achievements.entries[5020015]?.finishTime ?? 0, 0)
        f.call('MultiCampaignQuit')
        enter()
        const { source } = lastKill(false),
            before = structuredClone(state()),
            disk = sql(),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...rest) {
            if (type === notice && value.achievements.some((a) => a.id === 5020015 && a.count[0] === 1)) {
                intercepted = true
                throw Error('npc-single-kill-codec')
            }
            return encode.call(this, type, value, ...rest)
        }
        assert.throws(() => f.game.tickArena(f.session.id, f.session), /npc-single-kill-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        const packets = f.game.tickArena(f.session.id, f.session)
        assert.equal(state().npcSingleKiboKillProgress.peak, 8)
        assert.equal(arena().singleKiboKillReceipt.actor, source.uuid)
        assert.equal(state().achievements.entries[5020015].value, 1)
        assert(packets.some((packet) => packet.id === 9900))
        const saved = structuredClone(state().npcSingleKiboKillProgress)
        f.game.tickArena(f.session.id, f.session)
        assert.deepEqual(state().npcSingleKiboKillProgress, saved)
        f.call('AchievementReward', { u32: 5020015 })
        f.call('MultiCampaignQuit')
        enter()
        f.store.transact(f.session.id, now, (s) => {
            const actor = Object.values(s.combat.npcDuel.actors).find((a) => a.camp === 1)
            s.combat.npcDuel.statistics = { [actor.uuid]: { kill: 8 } }
        })
        f.call('MultiCampaignQuit')
        assert.deepEqual(state().npcSingleKiboKillProgress, saved, 'quit cannot import a statistics checkpoint')
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(state().npcSingleKiboKillProgress, saved)
        assert(state().achievements.entries[5020015].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
