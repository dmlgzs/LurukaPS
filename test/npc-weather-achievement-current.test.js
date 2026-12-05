import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { achievementLedger } from '../src/achievements.js'
import { arenaElementMetadata } from '../src/npc-kibo-elements.js'
import { expandBattleReport } from '../src/combat-state.js'
import {
    observeNpcWeatherExecution,
    npcWeatherProgressValue,
    npcWeatherEntityGuid,
} from '../src/npc-weather-progress.js'

test('owned deployed weather controller needs its observed native injection and seals the first goal durably and atomically', () => {
    const name = 'npc-weather-goal-current',
        file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-weather-goal-')), 'private.sqlite')
    let f = petModelFixture(name, file),
        now = 1800000000,
        reportSerial = 0
    f.game.clock = () => now
    try {
        const petId = 500871,
            skill = Number(f.tables.find('pet', petId).kiboBPropertyskillList.split('#')[1]),
            parentConfig = 510208711,
            metadata = arenaElementMetadata(parentConfig),
            childConfig = metadata.injections.find((row) => row.path.startsWith('matchElementDataList[')).config_id,
            goal = f.tables.get('achievement').find((row) => row.finishCondition === '15061#1'),
            value = () => achievementLedger(f.state()).entries[goal.id]?.value ?? 0
        assert.equal(skill, 51020871)
        assert.equal(metadata.type, 'ConfigTWeatherControlElementParams')
        assert.equal(
            f.tables.find('pet', petId).element,
            '5',
            'the sampled Snow3/flag32 controller matches this current ice pet',
        )
        let guids
        f.store.transact(f.session.id, now, (state) => {
            state.tasks = []
            state.player.basic_info.lv = 70
            state.kiboDuelAreas = { 1: { id: 1, lvl: 8, exp: 0, got_lvl_reward: [1] } }
            const before = new Set(state.pets.map((p) => p.guid))
            grantRewards(f.tables, state, [
                { itemtype: 5, itemid: petId, itemnum: 1 },
                { itemtype: 5, itemid: 500001, itemnum: 7 },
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
        now = Math.ceil(f.state().combat.npcDuel.intro_until)
        f.game.tickArena(f.session.id, f.session)
        now += 20
        f.game.tickArena(f.session.id, f.session)
        const run = () => f.state().combat.npcDuel,
            caster = Object.values(run().actors).find((r) => r.camp === 1 && r.config_id === petId)
        assert(caster && caster.skill_levels[skill])
        if (!run().in_fight[caster.uuid])
            f.call('KiboDuelArenaSummonReq', {
                pet_guid: caster.uuid,
                source_pet_guid: caster.source_guid,
                pos: run().positions.selfSummon.pos,
                angle: caster.angle,
            })
        assert(run().in_fight[caster.uuid])
        const weather = npcWeatherEntityGuid(f.tables, f.state())
        assert.equal(
            weather,
            '1873497444987126350',
            'the current Native arena lookup names the map world item, not the casting pet',
        )
        assert(f.tables.find('worldmap_' + f.state().world.map_id, 1000014))
        f.call('TryCreateWorldObj', { objs: [weather] })
        const parentUid = '900001',
            childUid = '900002',
            report = (uid, config, parent = '0', sourceType = 1) => {
                const ids = [],
                    index = (v) => {
                        v = String(v)
                        if (v === '0') return '0'
                        let i = ids.indexOf(v)
                        if (i < 0) {
                            i = ids.length
                            ids.push(v)
                        }
                        return String(i + 1)
                    },
                    child = sourceType === 6,
                    target = child ? caster.uuid : weather,
                    injectedSource = child ? weather : caster.uuid,
                    info = {
                        op: 1,
                        tar_id: index(target),
                        uniqueId: index(uid),
                        parentUniqueId: index(parent),
                        buff: {
                            cfg_id: Number(index(config)),
                            creator_id: index(caster.uuid),
                            source_id: index(injectedSource),
                            attacker_id: index(injectedSource),
                            executor_id: index(target),
                            begin_time: '0',
                            source_behavior_id: sourceType === 6 ? '0' : ((1n << 32n) | BigInt(skill)).toString(),
                        },
                        verify_info: {
                            battle_index: String(4294969000n + BigInt(++reportSerial)),
                            related_index: '0',
                            source_type: sourceType,
                            source_id: '0',
                            op_time: '0',
                        },
                    }
                return {
                    base_time: String(now * 1000 + reportSerial),
                    uint64_dic: ids,
                    battle_info: [{ element_info: info }],
                }
            }
        f.call('BattleInfoReduce', report(parentUid, parentConfig))
        assert.equal(value(), 0, 'creating the controller alone is not proof that its native injection executed')
        const request = report(childUid, childConfig, parentUid, 6),
            before = f.state(),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            disk = sql(),
            encode = f.protocol.encode,
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        const observed = expandBattleReport(request)[0].element_info,
            context = (state) => ({ state, tables: f.tables, now, arena_now_ms: now * 1000 }),
            npc = structuredClone(before),
            future = structuredClone(before),
            rebuilt = structuredClone(before),
            evicted = structuredClone(before),
            malformed = structuredClone(before)
        npc.combat.npcDuel.actors[caster.uuid].camp = 2
        assert.equal(observeNpcWeatherExecution(context(npc), observed), false)
        assert.equal(npcWeatherProgressValue(f.tables, npc, [15061, 1]), 0)
        const wrongTarget = structuredClone(before),
            wrongTargetChild = structuredClone(observed)
        wrongTarget.combat.elements[parentUid].tar_id = caster.uuid
        wrongTargetChild.buff.source_id = caster.uuid
        wrongTargetChild.buff.attacker_id = caster.uuid
        assert.equal(
            observeNpcWeatherExecution(context(wrongTarget), wrongTargetChild),
            false,
            'a controller put on the caster cannot stand in for the Native WeatherEntity target',
        )
        const wrongInjection = structuredClone(observed),
            enemy = Object.values(before.combat.npcDuel.actors).find((r) => r.camp === 2)
        wrongInjection.buff.source_id = enemy.uuid
        wrongInjection.buff.attacker_id = enemy.uuid
        assert.equal(
            observeNpcWeatherExecution(context(structuredClone(before)), wrongInjection),
            false,
            'a listed child must still carry the native parent-executor binding',
        )
        future.npcDuelWeatherProgress = { version: 2, future: true }
        const futureBefore = structuredClone(future)
        assert.equal(observeNpcWeatherExecution(context(future), observed), false)
        assert.deepEqual(future, futureBefore)
        rebuilt.combat.elements[parentUid].op = 10
        assert.equal(
            observeNpcWeatherExecution(context(rebuilt), observed),
            false,
            'a rebuild without the observed Add source is not a new weather action',
        )
        evicted.combat.npcDuel.origin_nodes = {}
        assert.equal(
            observeNpcWeatherExecution(context(evicted), observed),
            true,
            'the actual retained Add packet still provides its explicit caster and packed skill after bounded index eviction',
        )
        malformed.combat.elements[parentUid].verify_info.battle_index = 'not-a-uint64'
        assert.equal(
            observeNpcWeatherExecution(context(malformed), observed),
            false,
            'bad optional old proof does not throw through a valid combat action',
        )
        assert.deepEqual(f.state(), before)
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('weather-first-goal-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('BattleInfoReduce', request), /weather-first-goal-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('BattleInfoReduce', request),
            sync = packets.find((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert.equal(value(), 1)
        assert.equal(f.state().npcDuelWeatherProgress.first.parent_executor, weather)
        assert(sync && f.protocol.decode(schema, sync.payload).achievements.some((r) => r.id === goal.id))
        assert.equal(
            JSON.parse(sql().state).npcDuelWeatherProgress.first.parent_config,
            parentConfig,
            'the first proof is durable in this one-way battle transaction',
        )
        const proof = structuredClone(f.state().npcDuelWeatherProgress)
        f.call('BattleInfoReduce', request)
        assert.deepEqual(f.state().npcDuelWeatherProgress, proof)
        f.call('AchievementReward', { u32: goal.id })
        f.call('AchievementReward', { u32: goal.id })
        const completed = structuredClone(achievementLedger(f.state()).entries[goal.id])
        f.call('KiboDuelSurrender')
        f.call('MultiCampaignQuit')
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(f.state().npcDuelWeatherProgress, proof)
        assert.deepEqual(achievementLedger(f.state()).entries[goal.id], completed)
    } finally {
        f.store.close()
    }
})
