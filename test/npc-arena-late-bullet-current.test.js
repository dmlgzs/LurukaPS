import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('late arena bullet damage remains valid after owner death and each batch acknowledges final target HP', () => {
    const f = npc501Fixture('duel-late-bullet-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        const run = () => f.state().combat.npcDuel,
            own = Object.values(run().actors).find((actor) => actor.camp === 1 && run().in_fight[actor.uuid]),
            enemy = Object.values(run().actors).find((actor) => actor.camp === 2 && run().in_fight[actor.uuid]),
            hp = f.state().combat.entities[own.uuid].hp,
            parent = '1153319194295345650',
            child = '1153319211475214834'
        assert.equal(enemy.config_id, 500020)
        assert(enemy.skill_levels[5030012] > 0)
        // Anchor the already-synchronized skill and parent before death. This
        // fixture tests its late child/HP receipts, not the NPC's AI choice.
        f.call('SkillStart', {
            unit_id: enemy.uuid,
            skill: { skill_id: 5030012, begin_time: String(f.nowMs) },
            op_time: String(f.nowMs),
            verify_info: { battle_index: '8100', source_type: 5, op_time: String(f.nowMs) },
        })
        f.call('CreateBullet', {
            unit_id: enemy.uuid,
            op_time: String(f.nowMs),
            bullet_info: [
                {
                    bullet_id: parent,
                    skill_id: 5030012,
                    config_id: 50300121,
                    creator_id: enemy.uuid,
                    verify_info: { battle_index: '8101', related_index: '8100', source_type: 1 },
                },
            ],
        })
        f.call('BattleInfoReduce', {
            base_time: String(f.nowMs),
            uint64_dic: [own.uuid, enemy.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -enemy.max_hp, dmg_inc_id: 3030 } }],
        })
        assert.equal(f.state().combat.entities[enemy.uuid].hp, 0)
        assert.equal(run().in_fight[enemy.uuid], undefined)
        f.call('SkillStop', {
            unit_id: enemy.uuid,
            skill_id: 5030012,
            op_time: String(f.nowMs),
            verify_info: { related_index: '8100', source_type: 5, op_time: String(f.nowMs) },
        })
        f.advance(700)
        f.call('CreateBullet', {
            unit_id: enemy.uuid,
            op_time: String(f.nowMs),
            bullet_info: [
                {
                    bullet_id: child,
                    skill_id: 5030012,
                    config_id: 50300122,
                    creator_id: parent,
                    verify_info: { battle_index: '8102', related_index: '8101', source_type: 0, source_id: '3' },
                },
            ],
        })
        assert.equal(f.state().combat.bullets[child].unit_id, enemy.uuid)
        assert.equal(run().origin_nodes['8102'].kind, 'bullet')
        const report = (hits) =>
            f.call('BattleInfoReduce', {
                base_time: String(f.nowMs),
                uint64_dic: [enemy.uuid, own.uuid, '5030012'],
                battle_info: hits.map(([index, change]) => ({
                    hurt_info: { from_id: '1', tar_id: '2', skill_id: '3', hp_change: change, dmg_inc_id: index },
                })),
            })
        const hits = [
                [3031, -10],
                [3032, -10],
                [3033, -10],
            ],
            before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10706).rsp) throw Error('late-hurt-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => report(hits), /late-hurt-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const acceptedHp = (packets) =>
            f
                .decode(packets, 'SCProtoBattleInfoReduceNtf')
                .flatMap((packet) => packet.battle_info)
                .filter((row) => row.hurt_info)
                .map((row) => row.hurt_info.cur_hp)
        const packets = report(hits)
        assert.equal(f.state().combat.entities[own.uuid].hp, hp - 30)
        assert.deepEqual(acceptedHp(packets), [hp - 30, hp - 30, hp - 30], 'official2973 uses one final HP snapshot')
        assert.equal(run().statistics[enemy.uuid].damage, 30)
        assert.deepEqual(acceptedHp(report(hits)), [hp - 30, hp - 30, hp - 30])
        assert.equal(run().statistics[enemy.uuid].damage, 30)
        const mixed = report([
            [3031, -10],
            [3034, -1],
        ])
        assert.deepEqual(acceptedHp(mixed), [hp - 31, hp - 31])
        assert.equal(run().statistics[enemy.uuid].damage, 31)
        const remaining = f.state().combat.entities[own.uuid].hp
        const lethal = report([
            [3035, -1],
            [3036, -remaining],
        ])
        assert.deepEqual(acceptedHp(lethal), [0, 0], 'a later HP ACK must not rewind the earlier terminal10009')
        assert(lethal.findIndex((packet) => packet.id === 10009) < lethal.findIndex((packet) => packet.id === 10706))
        assert.equal(f.state().combat.entities[own.uuid].hp, 0)
        assert.equal(f.state().combat.entities[enemy.uuid].hp, 0)
        assert.equal(run().in_fight[own.uuid], undefined)
        assert.equal(run().in_fight[enemy.uuid], undefined)
        assert.equal(run().statistics[enemy.uuid].kill, 1)
    } finally {
        f.close()
    }
})
