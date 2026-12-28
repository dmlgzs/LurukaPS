import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

function ready(name, duelId = 501) {
    const f = npcArenaFixture(name, duelId)
    f.prepare()
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.call('ControlMapAI', { control_type: 1, status: 1 })
    f.ready()
    const run = () => f.state().combat.npcDuel
    const own = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid])
    const enemy = Object.values(run().actors).find((a) => a.camp === 2 && run().in_fight[a.uuid])
    const hurt = (source, target, index, amount) =>
        f.call('BattleInfoReduce', {
            base_time: String(f.nowMs),
            uint64_dic: [source.uuid, target.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -amount, dmg_inc_id: index } }],
        })
    return { f, run, own, enemy, hurt }
}

test('accepted own death restores table PlayerCost immediately and atomically without duplicate refunds', () => {
    const { f, run, own, enemy, hurt } = ready('arena-own-death-cost-current')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.combat.npcDuel.energy[1] = { points: 20.25, at: f.nowMs / 1000 }
        })
        hurt(enemy, own, 7100, 1)
        assert.equal(run().energy[1].points, 20.25, 'nonlethal damage does not restore points')
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11814).rsp) throw Error('death-cost-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => hurt(enemy, own, 7101, own.max_hp), /death-cost-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const packets = hurt(enemy, own, 7101, own.max_hp)
        assert.equal(run().energy[1].points, 20.25 + f.duel.PlayerCost * 100)
        assert.equal(run().energy[2].points, 0, 'the killer does not receive the victim camp refund')
        const point = f.decode(packets, 'SCProtoKiboDuelArenaActionPointSync').at(-1)
        assert.equal(point.current_points, Math.floor(run().energy[1].points))
        assert(packets.findIndex((p) => p.id === 11814) < packets.findIndex((p) => p.id === 10757))
        hurt(enemy, own, 7101, own.max_hp)
        hurt(enemy, own, 7102, own.max_hp)
        assert.equal(run().energy[1].points, 20.25 + f.duel.PlayerCost * 100)
    } finally {
        f.close()
    }
})

test('accepted enemy death restores NpcCost and enables a real replacement without sending NPC points as player points', () => {
    const { f, run, own, enemy, hurt } = ready('arena-npc-death-cost-current', 1003)
    try {
        assert.equal(run().energy[2].points, 0)
        const packets = hurt(own, enemy, 7200, enemy.max_hp)
        assert.equal(run().energy[2].points, f.duel.NpcCost * 100)
        assert.equal(run().energy[1].points, 0)
        assert.equal(f.decode(packets, 'SCProtoKiboDuelArenaActionPointSync').length, 0)
        hurt(own, enemy, 7200, enemy.max_hp)
        hurt(own, enemy, 7201, enemy.max_hp)
        assert.equal(run().energy[2].points, f.duel.NpcCost * 100)
        const next = Object.values(run().actors).find((a) => a.camp === 2 && a.uuid !== enemy.uuid)
        const deployed = f.call('PVEEnemySummonReq', {
            pet_guid: next.uuid,
            pos: run().positions.enemySummon.pos,
            angle: run().positions.enemySummon.angle,
        })
        assert(run().in_fight[next.uuid])
        assert.equal(f.decode(deployed, 'SCProtoKiboInFightChange').length, 1)
        assert.equal(run().energy[2].points, f.duel.NpcCost * 100 - 100)
    } finally {
        f.close()
    }
})
