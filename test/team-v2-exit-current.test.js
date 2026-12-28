import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { currentBulletCatalogue } from '../src/current-bullet-catalogue.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { arenaElementPacket } from '../src/npc-kibo-controls.js'

test('captain scene exit preserves the admitted encounter while the remaining member controls it to victory and final exit closes the run', () => {
    const f = sharedSceneFixture(),
        runId = f.room().run_id,
        run = () => f.runs.read(runId),
        hero = (who) => currentMapFormation(f.state(who)).control,
        first = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        stamp = String(f.now() * 1000 + 20),
        skill = pairs(heroBattleConfig(tables, hero(0)).skillList).get(4),
        bullet = '9007199254740993',
        id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        hurt = (who, source, target, amount, index) =>
            f.call(who, 'BattleInfoReduce', {
                base_time: stamp,
                uint64_dic: [source, target],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: amount, dmg_inc_id: index } }],
            })
    try {
        for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        f.call(0, 'WorldObjInteract', {
            objs: [
                {
                    obj: {
                        obj_id: f.compiled.stages[0].row.id,
                        complete: true,
                        state_data: { complete: true, step: 1 },
                    },
                },
            ],
        })
        assert.equal(run().encounter.control.player_id, f.id(0))
        const ownerHero = hero(0).guid,
            remainingHero = hero(1).guid,
            ownerReturn = structuredClone(f.state(0).entrust.run.return_world),
            remainingReturn = structuredClone(f.state(1).entrust.run.return_world)
        hurt(0, ownerHero, first, -7, 1)
        f.call(0, 'CreateBullet', {
            unit_id: ownerHero,
            op_time: stamp,
            bullet_info: [
                {
                    bullet_id: bullet,
                    config_id: currentBulletCatalogue(tables).values().next().value.id,
                    skill_id: skill,
                    creator_id: ownerHero,
                    target_id: first,
                },
            ],
        })
        const spawned = f.call(0, 'CreateSummon', {
                unit_id: ownerHero,
                op_time: stamp,
                summon_info: {
                    summon_type: 1,
                    config_id: run().encounter.entities[first].config_id,
                    lv: 1,
                    skill_id: skill,
                    attrButeInfos: [
                        {
                            attrId: 5,
                            attr_values: [
                                { attr_type: 0, value: 10 },
                                { attr_type: 6, value: 0 },
                            ],
                        },
                    ],
                },
                verify_info: { battle_index: '501', source_type: 1, source_id: '-1' },
            }),
            summon = decode(spawned.find((packet) => packet.id === id('SCProtoCreateSummon'))).unit_id
        f.call(1, 'PlayerHatredIncSync', {
            inc: true,
            info: { id: String(f.id(1)), target_obj_ids: [ownerHero, first], player_obj_ids: [String(f.id(0))] },
        })
        const effect = {
            op: 1,
            tar_id: first,
            uniqueId: '9007199254740994',
            buff: {
                cfg_id: tables.get('skillsub_ele_value').find((row) => row.elementId > 0).elementId,
                attacker_id: ownerHero,
                executor_id: first,
                source_id: ownerHero,
                creator_id: ownerHero,
                layer: 1,
            },
        }
        f.call(0, 'BattleInfoReduce', { ...arenaElementPacket([effect]), base_time: stamp })
        assert(run().encounter.elements[effect.uniqueId])
        const before = structuredClone(run()),
            beforeStates = [0, 1].map((who) => structuredClone(f.state(who))),
            beforeRoom = structuredClone(f.room()),
            original = f.game.packet
        let afterWrite = false
        try {
            f.game.packet = function (name, value, ...rest) {
                if (name === 'SCProtoControlChangeByAddNtf') {
                    afterWrite = run().departures?.[f.id(0)]?.reason === 'quit'
                    throw Error('injected-exit-control-output')
                }
                return original.call(this, name, value, ...rest)
            }
            assert.throws(() => f.call(0, 'CampaignQuit'), /injected-exit-control-output/)
        } finally {
            f.game.packet = original
        }
        assert(afterWrite)
        assert.deepEqual(run(), before)
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            beforeStates,
        )
        assert.deepEqual(f.room(), beforeRoom)

        const quit = f.call(0, 'CampaignQuit'),
            saved = run()
        assert.equal(f.state(0).sharedTeamRun, undefined)
        assert.equal(f.state(0).entrust.run, undefined)
        assert.deepEqual(
            Object.fromEntries(Object.keys(ownerReturn).map((key) => [key, f.state(0).world[key]])),
            ownerReturn,
        )
        assert.equal(f.state(1).world.map_id, saved.map_id)
        assert.deepEqual(
            saved.encounter.entities,
            before.encounter.entities,
            'Handoff must not recreate/heal the monster roster',
        )
        assert.equal(saved.encounter.control.player_id, f.id(1))
        assert.equal(saved.encounter.control.epoch, before.encounter.control.epoch + 1)
        assert.equal(saved.encounter.bullets[bullet].removed, true)
        assert.equal(saved.encounter.summons[summon].removed, true)
        assert.equal(f.room().members.find((member) => member.id === f.id(0)).play, false)
        const graph = f.state(1).combat.hatred.players[String(f.id(1))]
        assert.deepEqual(graph.target_obj_ids, [first])
        assert.deepEqual(graph.player_obj_ids, [])
        assert(
            quit.some(
                (packet) =>
                    packet.recipient === f.id(1) &&
                    packet.id === id('SCProtoObjDisappearNtf') &&
                    decode(packet).agent_uid === before.player_agents[f.id(0)],
            ),
        )
        const roster = quit.find(
            (packet) => packet.recipient === f.id(1) && packet.id === id('CSProtoMultiCampaignBaseInfoSync'),
        )
        assert.deepEqual(
            decode(roster).player_list.map((row) => row.pid),
            [f.id(1)],
        )
        assert.equal(f.runs.proxyReportStatus(f.query(1)).all_current, true)
        f.call(0, 'CampaignQuit')
        const outside = structuredClone(f.state(0))

        assert(
            run().encounter.elements[effect.uniqueId],
            'Leaving must not arbitrarily end effects on remaining executors',
        )
        f.call(1, 'BattleInfoReduce', { ...arenaElementPacket([{ ...effect, op: 2 }]), base_time: stamp })
        assert.equal(
            run().encounter.elements[effect.uniqueId],
            undefined,
            'The current executor still handles expiry with a historical caster identity',
        )

        // Finish this one actual configured encounter;no story/type matrix.
        let index = 2
        const late = hurt(1, ownerHero, first, -3, index++)
        assert(
            !late.some((packet) => packet.recipient === f.id(0)),
            'Late effects keep historical caster identity without delivering back into its old scene',
        )
        assert.equal(run().encounter.entities[first].hp, before.encounter.entities[first].hp - 3)
        for (const stage of f.compiled.stages.filter((stage) => stage.type === 50)) {
            const root = BigInt(stage.row.id)
            const ids = Object.keys(run().encounter.entities).filter((uuid) => (BigInt(uuid) & 0xffffffffn) === root)
            for (const target of ids) {
                const hp = run().encounter.entities[target].hp
                const packets = hurt(1, remainingHero, target, -hp, index++)
                assert(!packets.some((packet) => packet.recipient === f.id(0)))
            }
        }
        assert.equal(run().phase, 'complete')
        assert.equal(f.state(1).entrust.run.battle_complete, true)
        assert.deepEqual(f.state(0), outside, 'The departed account must not be settled or rewritten by later victory')
        f.call(1, 'CampaignQuit')
        assert.equal(run().phase, 'closed')
        assert.equal(f.room().state, 1)
        assert.equal(f.room().run_id, undefined)
        assert.equal(f.state(1).sharedTeamRun, undefined)
        assert.deepEqual(
            Object.fromEntries(Object.keys(remainingReturn).map((key) => [key, f.state(1).world[key]])),
            remainingReturn,
        )
        f.call(1, 'CampaignQuit')
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
