import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaCorpseDeadline, rearmArenaCorpses } from '../src/npc-kibo-corpses.js'

test('current corpseTime retires confirmed arena deaths once during pause and settlement, with codec rollback and rebuild gating', () => {
    const f = npc501Fixture('duel-corpse-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        const run = () => f.state().combat.npcDuel,
            own = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid]),
            enemies = Object.values(run().actors).filter((a) => a.camp === 2),
            hurt = (victim, index) =>
                f.call('BattleInfoReduce', {
                    base_time: String(f.nowMs),
                    uint64_dic: [own.uuid, victim.uuid],
                    battle_info: [
                        { hurt_info: { from_id: '1', tar_id: '2', hp_change: -victim.max_hp, dmg_inc_id: index } },
                    ],
                }),
            checkRemoval = (packets, victim) => {
                assert.deepEqual(f.decode(packets, 'SCProtoBatchControlOwnerChangeNtf')[0].del_data, [
                    { agent_uid: victim.uuid },
                ])
                assert.deepEqual(f.decode(packets, 'SCProtoBatchObjDisappearNtf')[0].obj, [{ agent_uid: victim.uuid }])
                assert(packets.findIndex((p) => p.id === 11069) < packets.findIndex((p) => p.id === 11065))
                assert.equal(
                    f.decode(packets, 'SCProtoKiboInFightChange').length,
                    0,
                    'retirement must not teleport a corpse out of fight',
                )
            }
        const first = enemies.find((a) => run().in_fight[a.uuid])
        hurt(first, 1)
        const unit = f.tables.find('unit', f.tables.find('pet', first.config_id).unitId),
            delay = Math.round(unit.corpseTime * 1000),
            at = f.nowMs + delay
        assert.equal(run().corpse_retire_at[first.uuid], at)
        assert.equal(delay, 3350, 'current official actors retire after the current unit corpseTime')
        f.advance(1000)
        f.call('GamePause', { operate: true, game_time: String(f.nowMs) })
        const frozen = structuredClone({ scores: run().scores, energy: run().energy })
        f.advance(at - f.nowMs - 1)
        assert.equal(f.tick().length, 0)
        f.advance(1)
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11065).rsp) throw Error('arena-corpse-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.tick(), /arena-corpse-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        checkRemoval(f.tick(), first)
        assert.equal(run().aoi_retired[first.uuid], true)
        assert.deepEqual(run().corpse_retire_at, {})
        assert.deepEqual({ scores: run().scores, energy: run().energy }, frozen)
        assert(run().pause)
        assert.equal(f.tick().length, 0)
        const rebuilt = structuredClone(f.state())
        rebuilt.combat.npcDuel = { ...rebuilt.combat.npcDuel, aoi_retired: {}, corpses_awaiting_load: true }
        delete rebuilt.kiboDuelLoadingCompleteAt
        assert.equal(arenaCorpseDeadline(rebuilt), Infinity)
        rebuilt.kiboDuelLoadingCompleteAt = f.nowMs / 1000
        rearmArenaCorpses({ state: rebuilt, tables: f.tables, now: f.nowMs / 1000, arena_now_ms: f.nowMs })
        assert.equal(
            arenaCorpseDeadline(rebuilt),
            f.nowMs + delay,
            'newly rebuilt dead actors get their own presentation interval',
        )
        f.call('GamePause', { operate: false, game_time: String(f.nowMs) })
        f.advance(15000)
        f.tick()
        const second = enemies.find((a) => !run().dead[a.uuid])
        f.call('PVEEnemySummonReq', {
            pet_guid: second.uuid,
            pos: run().positions.enemySummon.pos,
            angle: run().positions.enemySummon.angle,
        })
        // Surrender now exits immediately. Exercise the full settlement
        // interval with a real lethal hit at the final score threshold.
        const penalty = Number(
            f.tables.get('game').find((row) => row.title === 'KIBO_DUEL_ARENA_MODE_DEAD_SCORE').value,
        )
        f.store.transact(f.session.id, 0, (state) => {
            state.combat.npcDuel.scores[second.camp] = penalty
        })
        hurt(second, 2)
        const secondAt = run().corpse_retire_at[second.uuid]
        assert.equal(run().scoreOutcome.source, 'death')
        f.tick()
        assert.equal(f.state().multiCampaign.arena_status, 6)
        const until = run().exit_at
        f.advance(secondAt - f.nowMs - 1)
        assert.equal(f.tick().length, 0)
        f.advance(1)
        checkRemoval(f.tick(), second)
        assert.equal(f.state().multiCampaign.arena_status, 6)
        assert.equal(run().exit_at, until)
        f.advance(Math.ceil(until * 1000) - f.nowMs)
        assert.deepEqual(
            f.decode(f.tick(), 'SCProtoKiboDuelArenaInfoSync').map((p) => p.status),
            [7],
        )
        const remaining = Object.keys(run().actors).filter((id) => !run().aoi_retired[id])
        assert.equal(remaining.length, 14)
        const exit = f.call('MultiCampaignQuit')
        const [withdraw] = f.decode(exit, 'SCProtoBatchControlOwnerChangeNtf')
        assert.deepEqual(
            withdraw.del_data.map((row) => row.agent_uid),
            remaining,
        )
        const removed = f.decode(exit, 'SCProtoBatchObjDisappearNtf')[0].obj.map((row) => row.agent_uid)
        assert.equal(removed.length, remaining.length + 1)
        assert(!removed.includes(first.uuid) && !removed.includes(second.uuid))
    } finally {
        f.close()
    }
})
