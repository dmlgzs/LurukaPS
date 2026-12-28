import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementCatalogue } from '../src/achievements.js'
import { arenaTiming } from '../src/npc-kibo-clock.js'

test('natural NPC first-hold uses the selected uninterrupted deployment, not final presence or a victory count', () => {
    const f = petModelFixture('npc-first-hold-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        run = () => state().combat.npcDuel,
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let now = 1800000000,
        ids
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(5020016).supported, '15066 must use the common finish engine')
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((p) => p.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            ids = s.pets.filter((p) => !old.has(p.guid)).map((p) => p.guid)
            s.npcDuelEndProgress = { version: 1, revision: 1, counts: { '1:8': '3' } }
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
            f.call('KiboDuelArenaSetFirstReq', { pet_guid: ids[6] })
            f.call('KiboDuelArenaFirstConfirmReq')
            assert.equal(state().npcDuelEndProgress.firstHeld, undefined)
            now = Math.ceil(run().intro_until)
            f.game.tickArena(f.session.id, f.session)
            assert.equal(state().multiCampaign.arena_status, 4)
            const first = Object.values(run().actors).find((a) => a.source_guid === ids[6])
            assert.equal(first.slot, 7)
            assert.equal(run().in_fight[first.uuid].first, true)
            return first
        }
        const lateLoss = () => {
            now = Math.ceil(run().end_at) - 1
            f.store.transact(f.session.id, now, (s) => {
                s.combat.npcDuel.scores = { 1: 75, 2: 100 }
                s.combat.npcDuel.score_at = now
            })
            now = Math.ceil(run().end_at)
        }
        const first = enter(),
            alternate = Object.values(run().actors).find((a) => a.camp === 1 && a.slot === 1),
            timing = arenaTiming(f.tables, 2001),
            summonWait = Math.ceil(timing.schedule[0].interval + timing.gcd / 1000) + 1,
            summon = (actor, replacement) => ({
                pet_guid: actor.uuid,
                source_pet_guid: actor.source_guid,
                pos: run().positions.selfSummon.pos,
                angle: run().positions.selfSummon.angle,
                replace_kibo_guid: replacement,
            })
        assert.equal(
            state().achievements.entries[5020016]?.finishTime ?? 0,
            0,
            'old victories and a selected first are not continuity facts',
        )
        now += summonWait
        f.call('KiboDuelArenaSummonReq', summon(alternate, first.uuid))
        assert.equal(run().in_fight[first.uuid], undefined)
        now += summonWait
        f.call('KiboDuelArenaSummonReq', summon(first, alternate.uuid))
        assert.equal(run().in_fight[first.uuid].first, false)
        lateLoss()
        f.game.tickArena(f.session.id, f.session)
        assert.equal(run().result.result, 2)
        assert.equal(
            state().achievements.entries[5020016]?.finishTime ?? 0,
            0,
            'returning the original first before the end cannot restore continuity',
        )
        assert.notEqual(state().npcDuelEndProgress.firstHeld, true)
        f.call('MultiCampaignQuit')
        const held = enter()
        lateLoss()
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === notice && value.achievements.some((a) => a.id === 5020016 && a.count[0] === 1)) {
                intercepted = true
                throw Error('npc-first-hold-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.game.tickArena(f.session.id, f.session), /npc-first-hold-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.game.tickArena(f.session.id, f.session)
        assert.equal(run().result.result, 2, 'the current text does not require a win')
        assert.equal(state().npcDuelEndProgress.firstHeld, true)
        assert.equal(run().endAliveReceipt.firstHold.uuid, held.uuid)
        assert.equal(state().achievements.entries[5020016].value, 1)
        assert(BigInt(state().achievements.entries[5020016].finishTime) > 0n)
        assert.equal(JSON.parse(disk().state).npcDuelEndProgress.firstHeld, true)
        const revision = state().npcDuelEndProgress.revision
        f.game.tickArena(f.session.id, f.session)
        assert.equal(state().npcDuelEndProgress.revision, revision)
        f.call('MultiCampaignQuit')
        f.call('AchievementReward', { u32: 5020016 })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[5020016].claimed)
        assert.equal(state().npcDuelEndProgress.firstHeld, true)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
