import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { getEntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'
import { achievementLedger } from '../src/achievements.js'
import { crisisAchievementRule, crisisAchievementValue, crisisClearValue } from '../src/crisis-clear-progress.js'

test('real solo crisis death then heal remains disqualified while a200-second clean victory seals mode and earns scoped goals atomically', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-crisis-goals-')), 'private.sqlite'),
        name = 'crisis-achievement-current'
    let f = petModelFixture(name, file),
        now = 1800000000,
        serial = 0
    f.game.clock = () => now
    const route = getEntrustCatalog(f.tables).get(10401, 'crisis'),
        plan = crisisBlueprintPlan(f.tables, route.scene, route.crisis),
        goals = ['15057#4#10', '15058#1#200#4#1'].map((text) =>
            f.tables.get('achievement').find((r) => r.finishCondition === text),
        ),
        value = (goal) => achievementLedger(f.state()).entries[goal.id]?.value ?? 0,
        controlled = () => {
            const manager = f.state().player.group_mgrs.find((r) => r.type === 1)
            return manager.groups.find((r) => r.id === manager.cur_group).control
        },
        bosses = () =>
            Object.values(f.state().combat.entities).filter((e) => e.object_id === plan.story.boss_id && e.hp > 0),
        hurt = (from, target, delta) =>
            f.call('BattleInfoReduce', {
                base_time: String(now * 1000 + ++serial),
                uint64_dic: [from, target],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: delta } }],
            }),
        enter = () => {
            f.call('MultiCampaignCreate', { dungeon_id: route.crisis.dungeonId, scene_type: 12 })
            f.call('MultiCampaignPlayerLoadFinish')
            f.store.transact(f.session.id, now, (state) => {
                const run = state.entrust.run
                assert.equal(run.hero_deaths, 0)
                // Qualified final-boss/active-clock checkpoint; the final HP
                // transition, victory receipt and notifications remain real.
                run.stage_index = plan.story.boss_index
                run.battle_start_time = now
                run.materialStory = { phase: 'done', mid_run: true, story_id: plan.story.story_id }
                state.combat.entities = {}
                ensureEntrustSceneObjects(f.tables, state, now)
            })
            assert(bosses().length)
            return now
        },
        finish = () => {
            const limit = Math.max(
                ...bosses().map((e) => enemyDefinition(f.tables, f.state(), e.uuid).hp_phases?.length ?? 1),
            )
            let packets
            for (let phase = 0; phase < limit && !f.state().entrust.run.battle_complete; phase++) {
                for (const enemy of bosses()) {
                    const current = f.state(),
                        view = enemyHpView(enemyDefinition(f.tables, current, enemy.uuid), enemy.hp)
                    packets = hurt(controlled(), enemy.uuid, -view.hp)
                }
            }
            assert(f.state().entrust.run.battle_complete)
            return packets
        }
    try {
        assert(goals.every(Boolean))
        assert.equal(route.crisis.difficulty, 4)
        f.store.transact(f.session.id, now, (state) => {
            state.tasks = []
            state.player.basic_info.lv = 70
            grantRewards(f.tables, state, [{ itemtype: 1, itemid: 101003, itemnum: 1 }])
        })
        const main = controlled(),
            side = f.state().player.heros_info.heros.find((h) => h.conf_id === 101003).guid
        f.call('QuickChangeGroupInfo', {
            type: 1,
            id: 1,
            infos: [
                { hero_guid: main, pet_guid: '0' },
                { hero_guid: side, pet_guid: '0' },
            ],
        })
        const began = enter()
        now++
        const hp = f.state().player.heros_info.battle_infos.find((h) => h.hero_id === main).hp
        assert(hp > 0)
        hurt(bosses()[0].uuid, main, -hp)
        assert.equal(f.state().player.heros_info.battle_infos.find((h) => h.hero_id === main).hp, 0)
        assert.equal(f.state().entrust.run.hero_deaths, 1)
        f.call('GMCommand', modelCommand('heal', []))
        assert(f.state().player.heros_info.battle_infos.find((h) => h.hero_id === main).hp > 0)
        assert.equal(f.state().entrust.run.hero_deaths, 1)
        now = began + 201
        finish()
        const firstId = String(f.state().entrust.run.instance_id),
            first = f.state().crisisDungeons.victories[firstId]
        assert.equal(first.player_mode, 1)
        assert.equal(first.hero_deaths, 1)
        assert.equal(first.clearance_time, '201000')
        assert.equal(value(goals[0]), 0)
        assert.equal(value(goals[1]), 0)
        f.call('MultiCampaignQuit')
        f.store.transact(f.session.id, now, (state) => {
            // Nine trusted earlier clean victories isolate the ten-clear goal;
            // no replay of nine full dungeons or duplicate star payments.
            const saved = state.crisisDungeons
            for (let i = 0; i < 9; i++)
                saved.victories[String(1000 + i)] = {
                    ...structuredClone(first),
                    instance_id: 1000 + i,
                    hero_deaths: 0,
                    over_stars: [],
                    over_star_notified: true,
                }
            saved.records[route.crisis.id].clear_count += 9
            saved.revision += 9
            state.entrust.nextInstanceId = 1009
        })
        now += 1000
        const secondBegan = enter()
        now = secondBegan + 200
        // Earlier HP bars are separate, successful transactions. Inject the
        // failure only after those commits, at the final victory-producing hit.
        const earlierBars = Math.max(
            ...bosses().map((e) => (enemyDefinition(f.tables, f.state(), e.uuid).hp_phases?.length ?? 1) - 1),
        )
        for (let step = 0; step < earlierBars; step++) {
            for (const enemy of bosses()) {
                const definition = enemyDefinition(f.tables, f.state(), enemy.uuid),
                    view = enemyHpView(definition, enemy.hp)
                if (view.phase < (definition.hp_phases?.length ?? 1) - 1) hurt(controlled(), enemy.uuid, -view.hp)
            }
        }
        assert(!f.state().entrust.run.battle_complete)
        const before = f.state(),
            sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            disk = sql(),
            originalEncode = f.protocol.encode,
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === schema) throw Error('crisis-achievement-codec')
                return originalEncode.call(this, type, ...args)
            }
            assert.throws(finish, /crisis-achievement-codec/)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = originalEncode
        }
        const packets = finish(),
            id = String(f.state().entrust.run.instance_id),
            receipt = f.state().crisisDungeons.victories[id]
        assert.equal(receipt.player_mode, 1)
        assert.equal(receipt.hero_deaths, 0)
        assert.equal(receipt.clearance_time, '200000')
        assert.equal(value(goals[0]), 10)
        assert.equal(value(goals[1]), 1)
        const sync = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(
            !f.protocol.byName.get('CSProtoBattleInfoReduce').rsp,
            'the current battle report is one-way, not a request with an ACK schema',
        )
        const authority = packets.findIndex((p) => p.id === f.protocol.byName.get('SCProtoBattleInfoReduceNtf').id)
        assert(
            authority >= 0 && sync > authority,
            'publish scoped goals after the authoritative damage notification in the same response batch',
        )
        const wire = f.protocol.decode(schema, packets[sync].payload).achievements
        assert(goals.every((r) => wire.some((v) => v.id === r.id)))
        const qualified = f.state(),
            late = structuredClone(qualified),
            legacy = structuredClone(qualified),
            missingDeath = structuredClone(qualified),
            shared = structuredClone(qualified),
            higher = structuredClone(qualified)
        late.crisisDungeons.victories[id].clearance_time = '200001'
        assert.equal(
            crisisAchievementValue(f.tables, late, [15058, 1, 200, 4, 1]),
            0,
            'one millisecond past the boundary cannot qualify',
        )
        for (const row of Object.values(legacy.crisisDungeons.victories)) delete row.player_mode
        assert.equal(crisisAchievementValue(f.tables, legacy, [15058, 1, 200, 4, 1]), 0)
        assert.equal(crisisAchievementValue(f.tables, legacy, [15057, 4, 10]), 0)
        assert.equal(
            crisisClearValue(f.tables, legacy, [12253, 0, 1, 2]),
            11,
            'ordinary clear counts retain their original contract',
        )
        delete missingDeath.crisisDungeons.victories[id].hero_deaths
        assert.equal(
            crisisAchievementValue(f.tables, missingDeath, [15057, 4, 10]),
            9,
            'missing historical deaths do not mean zero deaths',
        )
        shared.crisisDungeons.victories[id].player_mode = 2
        assert.equal(crisisAchievementValue(f.tables, shared, [15058, 1, 200, 4, 1]), 0)
        assert.equal(crisisAchievementRule(f.tables, [15058, 2, 180, 4, 1]), false, 'multiplayer remains deferred')
        higher.crisisDungeons.victories[id].difficulty = 5
        assert.equal(
            crisisAchievementValue(f.tables, higher, [15058, 1, 200, 4, 1]),
            1,
            'reuse the approved minimum-difficulty policy',
        )
        assert.deepEqual(f.state(), qualified)
        for (const goal of goals) {
            f.call('AchievementReward', { u32: goal.id })
            f.call('AchievementReward', { u32: goal.id })
        }
        const victories = structuredClone(f.state().crisisDungeons.victories),
            completed = goals.map((r) => structuredClone(achievementLedger(f.state()).entries[r.id]))
        f.call('MultiCampaignQuit')
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(f.state().crisisDungeons.victories, victories)
        assert.deepEqual(
            goals.map((r) => achievementLedger(f.state()).entries[r.id]),
            completed,
        )
    } finally {
        f.store.close()
    }
})
