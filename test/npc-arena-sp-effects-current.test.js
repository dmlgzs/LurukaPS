import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { arenaProperty, captureArenaProperties, mergeArenaProperties } from '../src/npc-kibo-properties.js'
import { recordArenaSpElement, advanceArenaSp, arenaSpConfig } from '../src/npc-kibo-sp.js'
import { shiftArenaSimulationClocks } from '../src/npc-kibo-simulation-clocks.js'

test('10705 configured hand recovery produces10009 SP, reaches the native206 threshold and does not double retries', () => {
    const f = npcArenaFixture('arena-sp-effects-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        const run = () => f.state().combat.npcDuel,
            hand = Object.values(run().actors).find(
                (a) =>
                    a.camp === 1 &&
                    !run().in_fight[a.uuid] &&
                    f.tables.find('pet', a.config_id).kiboAutoCastSkill &&
                    arenaSpConfig(f.tables, a.config_id).ultimate.logic.startSkillListShape > 0,
            ),
            c = () => ({ state: f.state(), tables: f.tables, now: f.nowMs / 1000, arena_now_ms: f.nowMs }),
            report = (op, layer = 1) =>
                f.call('BattleInfoReduce', {
                    base_time: String(f.nowMs),
                    uint64_dic: [hand.uuid, '800000000000000001', '510202463'],
                    battle_info: [
                        {
                            element_info: {
                                op,
                                tar_id: '1',
                                uniqueId: '2',
                                buff: {
                                    cfg_id: op === 1 ? 3 : 0,
                                    layer,
                                    begin_time: '0',
                                    total_time: '114514',
                                    executor_id: '1',
                                    attacker_id: '1',
                                    source_id: '1',
                                    creator_id: '1',
                                },
                            },
                        },
                    ],
                })
        assert.equal(f.state().combat.entities[hand.uuid].sp, 0)
        report(1)
        assert.equal(arenaProperty(c(), hand.uuid, 226, 0, false), 25)
        report(1)
        assert.equal(arenaProperty(c(), hand.uuid, 226, 0, false), 25, 'UID retry replaces, rather than stacking')
        f.advance(1000)
        const before = structuredClone(f.state()),
            sql = f.sql(),
            original = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoObjBattleInfoSync') throw Error('SP-effect-codec')
                return original.call(this, name, ...args)
            }
            assert.throws(() => report(3, 2), /SP-effect-codec/)
            assert.deepEqual(f.state(), before, 'a failed10705 output rolls back energy, layers and deadlines')
            assert.deepEqual(f.sql(), sql)
        } finally {
            f.game.packet = original
        }
        const packets = f.tick(),
            sp = f
                .decode(packets, 'CSProtoObjBattleInfoSync')
                .flatMap((p) => p.infos)
                .find((p) => p.uuid === hand.uuid)
        assert.equal(sp.sp, 24, 'ten native Q16 steps, not a forced full-energy preview')
        assert.equal(sp.alive_state, 0)
        report(3, 2)
        assert.equal(arenaProperty(c(), hand.uuid, 226, 0, false), 50, 'absolute layers drive the property')
        const max = arenaProperty(c(), hand.uuid, 6)
        f.advance(30000)
        f.tick()
        assert.equal(f.state().combat.entities[hand.uuid].sp, max, 'a charged eligible hand card can pass IsShowRange')
        report(2)
        assert.equal(arenaProperty(c(), hand.uuid, 226, 0, false), 0)
    } finally {
        f.close()
    }
})

test('SP projection expires at simulation boundaries, freezes with pauses, and absolute reports/snapshots do not duplicate it', () => {
    const f = npcArenaFixture('arena-sp-effect-expiry-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        // Use an isolated draft for exact effect-time boundaries; no game or DB edits.
        const state = structuredClone(f.state()),
            c = { state, tables: f.tables, now: f.nowMs / 1000, arena_now_ms: f.nowMs },
            run = () => state.combat.npcDuel,
            hand = Object.values(run().actors).find((a) => a.camp === 1 && !run().in_fight[a.uuid]),
            event = {
                op: 1,
                tar_id: hand.uuid,
                uniqueId: '800000000000000002',
                buff: {
                    cfg_id: 510202464,
                    executor_id: hand.uuid,
                    source_id: hand.uuid,
                    begin_time: String(f.nowMs),
                    total_time: '1000',
                    layer: 1,
                },
            }
        recordArenaSpElement(c, event)
        assert.equal(arenaProperty(c, hand.uuid, 226, 0, false), 20)
        const snapshot = captureArenaProperties(c, hand.uuid)
        mergeArenaProperties(c, {
            uuid: hand.uuid,
            attrButeInfos: [{ attrId: 226, attr_values: [{ attr_type: 4, attr_tag: 0, value: 20 }] }],
        })
        assert.equal(arenaProperty(c, hand.uuid, 226, 0, false), 20, 'the absolute aggregate includes the known effect')
        c.arena_now_ms += 2000
        c.now += 2
        Object.assign(state.combat.npcDuel, shiftArenaSimulationClocks(run(), 2000))
        assert.equal(arenaProperty(c, hand.uuid, 226, 0, false), 20, 'world/performance pause shifts the deadline')
        c.arena_now_ms += 1000
        c.now += 1
        advanceArenaSp(c)
        assert.equal(state.combat.entities[hand.uuid].sp, 17, 'only the nine steps before the exact expiry recover')
        assert.equal(
            arenaProperty(c, hand.uuid, 226, 0, false),
            0,
            'expiration removes the known absolute-report contribution',
        )
        assert.equal(
            arenaProperty(c, hand.uuid, 226, 0, false, null, 0, snapshot),
            20,
            'a captured snapshot stays frozen',
        )
        assert.equal(
            state.combat.entities[hand.uuid].arena_properties[226]['4:0'],
            20,
            'projection never mutates absolute reports',
        )
    } finally {
        f.close()
    }
})
