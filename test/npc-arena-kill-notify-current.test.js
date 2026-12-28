import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('accepted NPC10705 emits one10757 after HP and score, with whole-request rollback and no duplicate death notices', () => {
    const f = npc501Fixture('duel-kill-notice-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        const run = () => f.state().combat.npcDuel,
            own = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid]),
            enemy = Object.values(run().actors).find((a) => a.camp === 2 && run().in_fight[a.uuid]),
            hurt = (index, amount) =>
                f.call('BattleInfoReduce', {
                    base_time: String(f.nowMs),
                    uint64_dic: [own.uuid, enemy.uuid],
                    battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -amount, dmg_inc_id: index } }],
                })
        assert.equal(f.decode(hurt(1, 1), 'CSProtoKiboDuelKillEvent').length, 0)
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10757).rsp) throw Error('kill-notice-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => hurt(2, enemy.max_hp), /kill-notice-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const packets = hurt(2, enemy.max_hp),
            notices = f.decode(packets, 'CSProtoKiboDuelKillEvent')
        assert.equal(notices.length, 1)
        assert.deepEqual(notices[0], {
            from: { uuid: own.uuid, conf_id: 500134, camp: 6, fo_type: 20, level: 30 },
            to: { uuid: enemy.uuid, conf_id: 500020, camp: 5, fo_type: 20, level: 5 },
        })
        const kill = packets.findIndex((p) => p.id === 10757),
            hp = packets.findIndex((p) => p.id === 10009),
            score = packets.findIndex((p) => p.id === 11805),
            hurtAck = packets.findIndex((p) => p.id === 10706)
        assert(hp >= 0 && score > hp && kill > score, 'kill UI follows authoritative HP and score updates')
        assert(hurtAck > kill, 'official kill notification precedes the hurt ACK that can finish local death')
        assert.equal(f.state().combat.entities[enemy.uuid].hp, 0)
        assert.equal(run().statistics[own.uuid].kill, 1)
        assert.equal(run().scores[2], 875)
        assert.equal(f.decode(packets, 'CSProtoHatredResetSync').length, 0, 'arena pets have no world enemy group')
        assert.equal(f.decode(hurt(2, enemy.max_hp), 'CSProtoKiboDuelKillEvent').length, 0)
        assert.equal(f.decode(hurt(3, enemy.max_hp), 'CSProtoKiboDuelKillEvent').length, 0)
        assert.equal(run().statistics[own.uuid].kill, 1)
        assert.equal(run().scores[2], 875)
    } finally {
        f.close()
    }
})
