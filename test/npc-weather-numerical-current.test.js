import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { npcWeatherEntityGuid } from '../src/npc-weather-entity.js'
import { arenaElementExecutionInput, recordArenaDamageElement } from '../src/npc-kibo-damage-inputs.js'
import { recordArenaElementOrigin } from '../src/npc-kibo-origins.js'
import { arenaExecutionFormula } from '../src/npc-kibo-formula-context.js'
import { arenaProperty } from '../src/npc-kibo-properties.js'
import { expandBattleReport } from '../src/combat-state.js'

test('current world weather skill0 computes configured DOT and Trigger healing without a fictitious roster actor', () => {
    const f = petModelFixture('npc-weather-numerical-current')
    let now = 1800000000,
        serial = 0
    f.game.clock = () => now
    try {
        let guids
        f.store.transact(f.session.id, now, (state) => {
            state.tasks = []
            state.player.basic_info.lv = 70
            state.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const before = new Set(state.pets.map((p) => p.guid))
            grantRewards(f.tables, state, [
                { itemtype: 5, itemid: 500007, itemnum: 1 },
                { itemtype: 5, itemid: 500046, itemnum: 1 },
                { itemtype: 5, itemid: 500001, itemnum: 6 },
            ])
            guids = state.pets.filter((p) => !before.has(p.guid)).map((p) => p.guid)
        })
        f.call('KiboDuelGetGroup', { u32: 2001 })
        f.call('KiboDuelGroupChange', {
            type: 6,
            group: {
                ...structuredClone(f.state().kiboDuelGroups[0]),
                slot: 1,
                duel_id: 2001,
                pet_guids: guids.map((id) => ({ id, is_trial: false })),
            },
        })
        f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
        f.call('MultiCampaignCreate', { dungeon_id: f.tables.find('kibo_duel', 2001).dungeonId })
        f.call('MultiCampaignPlayerLoaded')
        f.call('MultiCampaignPlayerLoadFinish')
        f.call('KiboDuelArenaFirstConfirmReq')
        const run = () => f.state().combat.npcDuel
        now = Math.ceil(run().intro_until)
        f.game.tickArena(f.session.id, f.session)
        now += 20
        f.game.tickArena(f.session.id, f.session)
        const fire = Object.values(run().actors).find((r) => r.camp === 1 && r.config_id === 500007),
            wood = Object.values(run().actors).find((r) => r.camp === 1 && r.config_id === 500046)
        for (const actor of [fire, wood]) {
            if (!run().in_fight[actor.uuid])
                f.call('KiboDuelArenaSummonReq', {
                    pet_guid: actor.uuid,
                    source_pet_guid: actor.source_guid,
                    pos: run().positions.selfSummon.pos,
                    angle: actor.angle,
                })
            assert(run().in_fight[actor.uuid])
        }
        assert(fire.skill_levels[50000730])
        assert(wood.skill_levels[50004608])
        const weather = npcWeatherEntityGuid(f.tables, f.state()),
            actors = Object.keys(run().actors).sort(),
            context = (state = f.state()) => ({ tables: f.tables, state, now, arena_now_ms: now * 1000 })
        assert.equal(weather, '1873497444987126350')
        f.call('TryCreateWorldObj', { objs: [weather] })
        const make = ({
            uid,
            config,
            target = wood.uuid,
            source = weather,
            parent = '0',
            type = 6,
            related = '0',
            skill = 0,
            op = 1,
            creator = target,
        }) => {
            const dictionary = [],
                index = (value) => {
                    value = String(value)
                    if (value === '0') return '0'
                    let i = dictionary.indexOf(value)
                    if (i < 0) {
                        i = dictionary.length
                        dictionary.push(value)
                    }
                    return String(i + 1)
                }
            const battleIndex = String(4294969500n + BigInt(++serial)),
                element = {
                    op,
                    tar_id: index(target),
                    uniqueId: index(uid),
                    parentUniqueId: index(parent),
                    ...([1, 7, 10].includes(op)
                        ? {
                              buff: {
                                  cfg_id: Number(index(config)),
                                  creator_id: index(creator),
                                  source_id: index(source),
                                  attacker_id: index(source),
                                  executor_id: index(target),
                                  begin_time: '0',
                                  source_behavior_id: skill
                                      ? ((1n << 32n) | BigInt(skill)).toString()
                                      : type === 2
                                        ? ((3n << 32n) | 500048017n).toString()
                                        : '0',
                              },
                          }
                        : {}),
                    verify_info: {
                        battle_index: battleIndex,
                        related_index: index(related),
                        source_type: type,
                        source_id: '0',
                        op_time: '0',
                    },
                }
            return {
                request: {
                    base_time: String(now * 1000 + serial),
                    uint64_dic: dictionary,
                    battle_info: [{ element_info: element }],
                },
                battleIndex,
            }
        }
        const send = (args) => {
            const built = make(args)
            f.call('BattleInfoReduce', built.request)
            return built
        }
        send({
            uid: '901001',
            config: 500007079,
            target: weather,
            source: fire.uuid,
            type: 1,
            skill: 50000730,
            creator: fire.uuid,
        })
        const dot = make({ uid: '901002', config: 500007078, parent: '901001' }),
            before = f.state(),
            disk = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp,
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('weather-numerical-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('BattleInfoReduce', dot.request), /weather-numerical-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(
                f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
                disk,
            )
        } finally {
            f.protocol.encode = encode
        }
        const bad = structuredClone(before),
            event = expandBattleReport(dot.request)[0].element_info
        bad.combat.elements['901001'].tar_id = fire.uuid
        recordArenaElementOrigin(context(bad), event)
        recordArenaDamageElement(context(bad), event)
        assert.equal(
            arenaElementExecutionInput(context(bad), '901002').status,
            'source-skill-levels-unavailable',
            'a controller on the casting pet cannot authorize an unrostered skill0 source',
        )
        const evicted = structuredClone(before),
            evictedContext = context(evicted)
        evicted.combat.npcDuel.origin_nodes = {}
        recordArenaElementOrigin(evictedContext, event)
        recordArenaDamageElement(evictedContext, event)
        assert.equal(
            arenaElementExecutionInput(evictedContext, '901002').status,
            'ready',
            'the live weather Add proves a fresh native child even after its old battle index is evicted',
        )
        f.call('BattleInfoReduce', dot.request)
        let numericalContext = context(),
            input = arenaElementExecutionInput(numericalContext, '901002')
        assert.equal(input.status, 'ready')
        assert.equal(input.skill, 0)
        assert.equal(input.level, null)
        assert.equal(input.record.snapshot_mode, 'own')
        assert.equal(input.parameter(0), 100)
        const maxHp = arenaProperty(numericalContext, wood.uuid, 5, undefined, false)
        const expected = Math.fround(Math.fround(maxHp * 100) / 10000)
        assert.equal(arenaExecutionFormula(numericalContext, input), expected)
        assert.equal(input.record.formula_trace.status, 'calculated')
        const snapshot = structuredClone(input.record.snapshots)
        now++
        send({ uid: '901002', op: 8 })
        input = arenaElementExecutionInput(context(), '901002')
        assert.equal(input.record.execution_kind, 'tick')
        assert.deepEqual(input.record.snapshots, snapshot)
        assert.equal(input.record.formula_trace.value, expected)
        const stale = structuredClone(f.state())
        stale.combat.npcDuel.generation++
        assert.equal(arenaElementExecutionInput(context(stale), '901002').status, 'source-skill-levels-unavailable')
        send({ uid: '901002', op: 2 })
        send({ uid: '901001', target: weather, op: 2 })
        send({
            uid: '901010',
            config: 500048016,
            target: weather,
            source: wood.uuid,
            type: 1,
            skill: 50004608,
            creator: wood.uuid,
        })
        const trigger = send({ uid: '901011', config: 500048017, parent: '901010' })
        const heal = make({
            uid: '901012',
            config: 500048010,
            parent: '901011',
            type: 2,
            related: trigger.battleIndex,
            creator: '0',
        })
        const wrong = structuredClone(f.state()),
            wrongEvent = expandBattleReport(heal.request)[0].element_info
        wrongEvent.buff.cfg_id = 500046027 // Same formula kind, but not this configured Trigger's child.
        recordArenaElementOrigin(context(wrong), wrongEvent)
        recordArenaDamageElement(context(wrong), wrongEvent)
        assert.equal(arenaElementExecutionInput(context(wrong), '901012').status, 'source-skill-levels-unavailable')
        f.call('BattleInfoReduce', heal.request)
        input = arenaElementExecutionInput(context(), '901012')
        assert.equal(input.status, 'ready')
        assert.equal(input.skill, 0)
        assert.equal(input.level, null)
        assert.equal(input.config.damageType, 5)
        assert.equal(input.record.snapshot_mode, 'none')
        assert.equal(input.origin.weather_source.executor, weather)
        assert.equal(input.record.formula_trace.status, 'calculated')
        assert.equal(input.record.formula_trace.value, expected)
        assert.deepEqual(Object.keys(run().actors).sort(), actors)
        assert.equal(run().actors[weather], undefined)
        assert.equal(
            f.state().combat.entities[wood.uuid].hp,
            before.combat.entities[wood.uuid].hp,
            'formula observations do not fabricate HP changes or bypass the existing client-report authority',
        )
        f.call('KiboDuelSurrender')
        f.call('MultiCampaignQuit')
    } finally {
        f.store.close()
    }
})
