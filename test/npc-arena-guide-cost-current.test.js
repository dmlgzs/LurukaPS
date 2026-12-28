import test from 'node:test'
import assert from 'node:assert/strict'
import source from '../configs/npc-arena-guide-cost.json' with { type: 'json' }
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('current10705 executes configured guide cost once after real prerequisites, with rollback and no UID replay', () => {
    const f = npc501Fixture('duel-guide-cost-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        const run = () => f.state().combat.npcDuel,
            player = ((24n << 56n) | BigInt(f.session.id)).toString(),
            binding = source.bindings[f.duel.guideFsmPath][0],
            report = (uid, sourceId = '9', op = 1) =>
                f.call('BattleInfoReduce', {
                    base_time: String(f.nowMs),
                    uint64_dic: [player, uid, String(binding.config_id)],
                    battle_info: [
                        {
                            element_info: {
                                op,
                                tar_id: '1',
                                uniqueId: '2',
                                parentUniqueId: '0',
                                buff: {
                                    cfg_id: op === 1 ? 3 : 0,
                                    layer: 1,
                                    attacker_id: '1',
                                    executor_id: '1',
                                    source_id: '1',
                                    creator_id: '1',
                                },
                                verify_info: {
                                    battle_index: (BigInt(uid) + 10000n).toString(),
                                    related_index: '0',
                                    source_type: 6,
                                    source_id: sourceId,
                                    op_time: '1',
                                },
                            },
                        },
                    ],
                })
        report('8100')
        assert.equal(run().energy[1].points, 0, 'a configured ID alone cannot grant cost before its guide path')
        const own = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid]),
            enemy = Object.values(run().actors).find((a) => a.camp === 2 && run().in_fight[a.uuid])
        f.call('BattleInfoReduce', {
            base_time: String(f.nowMs),
            uint64_dic: [own.uuid, enemy.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -enemy.max_hp, dmg_inc_id: 1 } }],
        })
        for (const id of binding.requirements.guides) f.call('GuideUpdate', { id, sub_id: 0 })
        f.advance(15000)
        f.tick()
        const required = binding.requirements.summoned[0],
            second = Object.values(run().actors).find(
                (a) => a.camp === required.camp && a.config_id === required.config,
            )
        f.call('PVEEnemySummonReq', {
            pet_guid: second.uuid,
            pos: run().positions.enemySummon.pos,
            angle: run().positions.enemySummon.angle,
        })
        const points = run().energy[1].points
        report('8101', '0')
        assert.equal(
            run().energy[1].points,
            points,
            'BattleNodeBuff source must match current native AddBuffByEntityType',
        )
        const before = structuredClone(f.state()),
            sql = f.sql(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11814).rsp) throw Error('guide-cost-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => report('8102'), /guide-cost-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.protocol.encode = encode
        }
        const packets = report('8102')
        assert.equal(run().energy[1].points, 300)
        assert.equal(f.decode(packets, 'SCProtoKiboDuelArenaActionPointSync')[0].current_points, 300)
        assert.equal(Object.keys(run().guide_cost_receipts).length, 1)
        const next = Object.values(run().actors).find((a) => a.camp === 1 && !run().in_fight[a.uuid])
        f.call('KiboDuelArenaSummonReq', {
            pet_guid: next.uuid,
            source_pet_guid: next.source_guid,
            pos: run().positions.selfSummon.pos,
            angle: run().positions.selfSummon.angle,
        })
        assert.equal(run().energy[1].points, 200)
        report('8102')
        report('8102', '9', 2)
        report('8103')
        assert.equal(run().energy[1].points, 200, 'same UID, Del/Add, and new UID cannot repeat an acyclic source node')
        assert.equal(Object.keys(run().guide_cost_receipts).length, 1)
    } finally {
        f.close()
    }
})
