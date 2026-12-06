import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { arenaTiming } from '../src/npc-kibo-clock.js'
import { achievementCatalogue } from '../src/achievements.js'
import { npcFastKillValue, recordNpcFastKill } from '../src/npc-fast-kill-progress.js'

test('accepted three-kill client-time window excludes a pause boundary and commits native/batch fallback once with atomic delivery', () => {
    const f = petModelFixture('npc-fast-kill-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        run = () => state().combat.npcDuel,
        value = () => npcFastKillValue(f.tables, state(), [15067]),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let now = 1800000000,
        ids,
        damageIndex = 0
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(5020017).supported)
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const before = new Set(s.pets.map((pet) => pet.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            ids = s.pets.filter((pet) => !before.has(pet.guid)).map((pet) => pet.guid)
        })
        const timing = arenaTiming(f.tables, 2001),
            wait = Math.ceil(timing.schedule[0].interval + timing.gcd / 1000) + 1,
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
                f.call('ControlMapAI', { control_type: 1, status: 1 })
                f.store.transact(f.session.id, now, (s) => {
                    const penalty = Number(
                        f.tables.get('game').find((row) => row.title === 'KIBO_DUEL_ARENA_MODE_DEAD_SCORE').value,
                    )
                    s.combat.npcDuel.scores = { 1: penalty * 20, 2: penalty * 20 }
                    s.combat.npcDuel.score_at = now
                })
                const own = Object.values(run().actors).find((actor) => actor.camp === 1 && run().in_fight[actor.uuid]),
                    enemies = Object.values(run().actors)
                        .filter((actor) => actor.camp === 2)
                        .slice(0, 3)
                assert(f.tables.find('kibo_duel', 2001).KiboNumber >= 3)
                for (const actor of enemies) {
                    now += wait
                    f.call('PVEEnemySummonReq', {
                        pet_guid: actor.uuid,
                        source_pet_guid: '0',
                        ...run().positions.enemySummon,
                    })
                    assert(run().in_fight[actor.uuid])
                    f.store.transact(f.session.id, now, (s) => {
                        s.combat.entities[actor.uuid].hp = 1
                    })
                }
                return { own, enemies }
            },
            request = ({ own, enemies }, offsets) => ({
                base_time: String(now * 1000),
                uint64_dic: [own.uuid, ...enemies.map((actor) => actor.uuid)],
                battle_info: offsets.map(([slot, offset]) => ({
                    hurt_info: {
                        from_id: '1',
                        tar_id: String(slot + 2),
                        hp_change: -1,
                        dmg_inc_id: ++damageIndex,
                        ...(offset === undefined ? {} : { verify_info: { op_time: String(offset) } }),
                    },
                })),
            })
        const first = enter(),
            firstTime = now * 1000
        f.call(
            'BattleInfoReduce',
            request(first, [
                [0, 2000],
                [1, 1000],
            ]),
        )
        assert.equal(value(), 0)
        f.call('GamePause', { operate: true, game_time: String(firstTime + 1) })
        f.call('GamePause', { operate: false, game_time: String(firstTime + 2) })
        f.call('BattleInfoReduce', request(first, [[2, undefined]]))
        assert.equal(Object.keys(run().accepted_kill_events.byTarget).length, 3)
        assert.equal(new Set(Object.values(run().accepted_kill_events.byTarget).map((row) => row.segment)).size, 2)
        assert.equal(value(), 0, 'three kills within wall time cannot bridge a real pause, even a zero-duration pause')
        f.call('MultiCampaignQuit')
        const current = enter(),
            report = request(current, [
                [0, 3000],
                [1, 1500],
                [2, undefined],
            ]),
            before = state(),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        assert.equal(run().accepted_kill_events, undefined, 'new generation has no prior match evidence')
        let intercepted = false
        f.protocol.encode = function (type, message, ...args) {
            if (type === notice && message.achievements.some((row) => row.id === 5020017 && row.count[0] === 1)) {
                intercepted = true
                throw Error('npc-fast-kill-codec')
            }
            return encode.call(this, type, message, ...args)
        }
        assert.throws(() => f.call('BattleInfoReduce', report), /npc-fast-kill-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const frames = f.call('BattleInfoReduce', report)
        assert.equal(value(), 1)
        assert.equal(run().fastKillReceipt.events.length, 3)
        assert.equal(run().fastKillReceipt.events.at(-1).timeSource, 'client-batch')
        assert.equal(
            BigInt(run().fastKillReceipt.events.at(-1).atMs) - BigInt(run().fastKillReceipt.events[0].atMs),
            3000n,
        )
        assert.equal(JSON.parse(sql().state).npcFastKillProgress.completed, true)
        assert(frames.some((packet) => packet.id === 9900))
        for (const mode of ['outside-window', 'invalid-operation', 'retired-generation']) {
            const copy = structuredClone(state())
            delete copy.npcFastKillProgress
            delete copy.combat.npcDuel.fastKillReceipt
            const ledger = copy.combat.npcDuel.accepted_kill_events,
                row = ledger.byTarget[current.enemies[0].uuid]
            if (mode === 'outside-window') row.nativeMs = String(BigInt(row.batchMs) - 3001n)
            else if (mode === 'invalid-operation') {
                row.timeSource = 'invalid-operation'
                row.nativeMs = null
            } else ledger.generation--
            assert.equal(recordNpcFastKill({ state: copy, tables: f.tables }), false, mode)
        }
        const saved = state().npcFastKillProgress
        f.call('BattleInfoReduce', report)
        assert.deepEqual(state().npcFastKillProgress, saved)
        f.call('MultiCampaignQuit')
        assert.equal(value(), 1, 'a later exit does not erase the accepted three-kill event')
        f.call('AchievementReward', { u32: 5020017 })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(value(), 1)
        assert(state().achievements.entries[5020017].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
