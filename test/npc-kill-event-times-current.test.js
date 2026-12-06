import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { arenaTiming } from '../src/npc-kibo-clock.js'

test('accepted NPC kills retain native operation and client batch time separately without inferring a timed goal', () => {
    const f = petModelFixture('npc-kill-event-times'),
        encode = f.protocol.encode,
        state = () => f.state(),
        run = () => state().combat.npcDuel,
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let now = 1800000000,
        ids
    f.game.clock = () => now
    try {
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 70
            s.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const old = new Set(s.pets.map((p) => p.guid))
            grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 8 }])
            ids = s.pets.filter((p) => !old.has(p.guid)).map((p) => p.guid)
        })
        f.call('KiboDuelGetGroup', { u32: 2001 })
        f.call('KiboDuelGroupChange', {
            type: 6,
            group: {
                ...structuredClone(state().kiboDuelGroups[0]),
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
        // Isolate the public summon sequence from the NPC trainer's competing
        // deployment decisions; this control does not disable accepted damage.
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        const own = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid]),
            enemies = Object.values(run().actors).filter((a) => a.camp === 2),
            timing = arenaTiming(f.tables, 2001),
            wait = Math.ceil(timing.schedule[0].interval + timing.gcd / 1000) + 1
        // Isolate three timestamp observations from the match's score ending;
        // actual fatal HP transitions and score deductions still run normally.
        f.store.transact(f.session.id, now, (s) => {
            const penalty = Number(
                f.tables.get('game').find((row) => row.title === 'KIBO_DUEL_ARENA_MODE_DEAD_SCORE').value,
            )
            s.combat.npcDuel.scores = { 1: penalty * 9, 2: penalty * 9 }
            s.combat.npcDuel.score_at = now
        })
        const prepare = (target) => {
            now += wait
            f.call('PVEEnemySummonReq', { pet_guid: target.uuid, source_pet_guid: '0', ...run().positions.enemySummon })
            assert(run().in_fight[target.uuid])
            f.store.transact(f.session.id, now, (s) => {
                s.combat.entities[target.uuid].hp = 1
            })
        }
        const hit = (target, index, verify) => ({
            base_time: String(now * 1000),
            uint64_dic: [own.uuid, target.uuid],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -1,
                        dmg_inc_id: index,
                        ...(verify ? { verify_info: verify } : {}),
                    },
                },
            ],
        })
        prepare(enemies[0])
        const request = hit(enemies[0], 1, { op_time: '750' }),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            score = f.protocol.byName.get('SCProtoKiboDuelArenaScoreInfoSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === score) {
                intercepted = true
                throw Error('npc-kill-time-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('BattleInfoReduce', request), /npc-kill-time-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.call('BattleInfoReduce', request)
        assert(run().accepted_kill_events, 'a kill must retain its actual time evidence, not just a statistic count')
        const first = run().accepted_kill_events.byTarget[enemies[0].uuid]
        assert.equal(first.actorUuid, own.uuid)
        assert.equal(first.sourcePetGuid, own.source_guid)
        assert.equal(
            first.nativeMs,
            String(now * 1000 - 750),
            'expandBattleReport restores base minus wire-relative time',
        )
        assert.equal(first.batchMs, String(now * 1000))
        assert.equal(first.timeSource, 'native-operation')
        const facts = structuredClone(run().accepted_kill_events)
        f.call('BattleInfoReduce', request)
        assert.deepEqual(
            run().accepted_kill_events,
            facts,
            'a corpse or retry cannot overwrite the original kill clock',
        )
        prepare(enemies[1])
        f.call('BattleInfoReduce', hit(enemies[1], 2))
        const second = run().accepted_kill_events.byTarget[enemies[1].uuid]
        assert.equal(second.nativeMs, null, 'missing operation time stays unknown')
        assert.equal(second.batchMs, String(now * 1000))
        assert.equal(second.timeSource, 'client-batch')
        prepare(enemies[2])
        f.call('BattleInfoReduce', hit(enemies[2], 3, { op_time: String(now * 1000 + 1) }))
        assert.equal(
            state().combat.entities[enemies[2].uuid].hp,
            0,
            'optional time failure cannot suppress a normal accepted kill',
        )
        assert.equal(run().accepted_kill_events.byTarget[enemies[2].uuid].timeSource, 'invalid-operation')
        assert.equal(run().statistics[own.uuid].kill, 3)
        assert.equal(Object.keys(run().accepted_kill_events.byTarget).length, 3)
        assert.equal(
            state().achievements.entries[5020017]?.finishTime ?? 0,
            0,
            'time-policy choice is not implicitly approved',
        )
        const expected = structuredClone(run().accepted_kill_events)
        f.store.flushPending()
        assert.deepEqual(JSON.parse(disk().state).combat.npcDuel.accepted_kill_events, expected)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(
            state().combat?.npcDuel?.accepted_kill_events,
            undefined,
            'normal login cleanup cannot promote retired match evidence into a new run',
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
