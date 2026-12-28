import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { getEntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { crisisClearValue } from '../src/crisis-clear-progress.js'
import { journeyModel } from '../src/journey.js'

test('current difficultyIII victory completes II and III once from its saved difficulty and rolls back journey codec failure', () => {
    const f = petModelFixture('crisis-difficulty-current'),
        route = getEntrustCatalog(f.tables).get(10301, 'crisis'),
        plan = crisisBlueprintPlan(f.tables, route.scene, route.crisis),
        sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        targets = [5040204, 5040205, 5040206]
    let now = 1800000000
    f.game.clock = () => now
    try {
        assert.equal(route.crisis.difficulty, 3)
        assert.equal(route.crisis.difftype, 1)
        assert(targets.every((id) => journeyModel(f.tables).byTarget.get(id).supported))
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 60
        })
        f.call('MultiCampaignCreate', { dungeon_id: route.crisis.dungeonId, scene_type: 12 })
        f.call('MultiCampaignPlayerLoadFinish')
        f.store.transact(f.session.id, now, (s) => {
            // Trusted end-of-battle checkpoint: skip the two waves and opening
            // story, not the actual final death, victory receipt or goal update.
            const run = s.entrust.run
            run.stage_index = plan.story.boss_index
            run.battle_start_time = now - 10
            run.hero_deaths = 0
            run.squad_disabled_count = 0
            run.materialStory = { phase: 'done', mid_run: true, story_id: plan.story.story_id }
            s.combat.entities = {}
            ensureEntrustSceneObjects(f.tables, s, now)
        })
        const before = f.state(),
            hero = before.player.heros_info.heros.find((row) => row.type === 1 && !row.trail),
            boss = Object.values(before.combat.entities).filter((row) => row.object_id === plan.story.boss_id),
            saved = sql()
        assert(hero && boss.length && boss.every((row) => row.hp > 0))
        const damage = {
            base_time: String(++now * 1000),
            uint64_dic: [hero.guid, ...boss.map((row) => row.uuid)],
            battle_info: boss.map((row, i) => ({
                hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -row.hp },
            })),
        }
        f.protocol.encode = function (type, data) {
            if (type === f.protocol.byId.get(11880).rsp) throw Error('crisis-difficulty-journey-codec')
            return encode.call(this, type, data)
        }
        assert.throws(() => f.call('BattleInfoReduce', damage), /crisis-difficulty-journey-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        f.protocol.encode = encode
        const packets = f.call('BattleInfoReduce', damage),
            state = f.state(),
            receipt = Object.values(state.crisisDungeons.victories)[0]
        assert(state.entrust.run.battle_complete)
        assert.equal(receipt.difficulty, 3)
        assert.equal(receipt.entrust_type, 1)
        for (const id of targets.slice(0, 2)) {
            assert.equal(state.journey.targets[id].complete, true)
            assert.equal(state.journey.targets[id].value, 1)
        }
        assert(!state.journey.targets[targets[2]].complete)
        const progress = packets
            .filter((p) => p.id === 11880)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).journey_target)
        assert(targets.slice(0, 2).every((id) => progress.some((row) => row.target_id === id)))
        f.call('BattleInfoReduce', damage)
        assert.equal(Object.keys(f.state().crisisDungeons.victories).length, 1)
        assert.equal(crisisClearValue(f.tables, f.state(), [12253, 2, 1, 1]), 1)
        assert.equal(crisisClearValue(f.tables, f.state(), [12253, 3, 1, 1]), 1)
        assert.equal(crisisClearValue(f.tables, f.state(), [12253, 4, 1, 1]), 0)
        const legacy = structuredClone(f.state())
        delete legacy.crisisDungeons.victories[String(receipt.instance_id)].difficulty
        delete legacy.crisisDungeons.victories[String(receipt.instance_id)].entrust_type
        assert.equal(
            crisisClearValue(f.tables, legacy, [12253, 3, 1, 1]),
            0,
            'old missing difficulty is not inferred from the current entry',
        )
        assert.equal(
            crisisClearValue(f.tables, legacy, [12253, 0, 1, 2]),
            1,
            'existing aggregate count keeps its prior contract',
        )
        assert.equal(JSON.parse(sql().state).journey.targets[5040205].complete, true)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
