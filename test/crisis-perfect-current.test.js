import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { getEntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'
import { achievementCatalogue } from '../src/achievements.js'
import { crisisAchievementValue } from '../src/crisis-clear-progress.js'

test('solo crisis perfect completion reads committed zero-death facts and never infers missing or shared history', () => {
    const f = petModelFixture('crisis-perfect-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let now = 1800000000,
        serial = 0
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(5050028).supported, '16035 must join the unified crisis source')
        const route = getEntrustCatalog(f.tables).get(10401, 'crisis'),
            plan = crisisBlueprintPlan(f.tables, route.scene, route.crisis)
        f.store.transact(f.session.id, now, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.player.basic_info.lv = 70
            s.entrust = { records: {}, starRewards: {}, nextInstanceId: 1 }
        })
        // Explicit entry qualification follows the current rule rather than
        // replaying a chapter or treating a historical clear as this result.
        f.store.transact(f.session.id, now, (s) => {
            for (const term of route.crisis.taskUnlock.split('|').filter(Boolean)) {
                const [kind, target] = term.split('#').map(Number)
                if (kind === 2007 && !s.taskRecords.some((row) => row.task_id === target))
                    s.taskRecords.push({ task_id: target, count: 1, time: 1 })
                else if (kind === 2004) s.player.basic_info.lv = Math.max(s.player.basic_info.lv, target)
                else if (kind !== 2007) assert.fail('Unhandled explicit crisis prerequisite ' + term)
            }
        })
        f.call('MultiCampaignCreate', { dungeon_id: route.crisis.dungeonId, scene_type: 12 })
        f.call('MultiCampaignPlayerLoadFinish')
        f.store.transact(f.session.id, now, (s) => {
            const run = s.entrust.run
            run.stage_index = plan.story.boss_index
            run.battle_start_time = now
            run.materialStory = { phase: 'done', mid_run: true, story_id: plan.story.story_id }
            s.combat.entities = {}
            ensureEntrustSceneObjects(f.tables, s, now)
        })
        const source = state().player.group_mgrs.find((m) => m.type === 1).groups[0].control,
            enemies = () =>
                Object.values(state().combat.entities).filter((e) => e.object_id === plan.story.boss_id && e.hp > 0),
            hit = (enemy) => {
                const view = enemyHpView(enemyDefinition(f.tables, state(), enemy.uuid), enemy.hp)
                return f.call('BattleInfoReduce', {
                    base_time: String(now * 1000 + ++serial),
                    uint64_dic: [source, enemy.uuid],
                    battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -view.hp } }],
                })
            }
        assert(enemies().length)
        const phases = Math.max(
            ...enemies().map((e) => enemyDefinition(f.tables, state(), e.uuid).hp_phases?.length ?? 1),
        )
        for (let phase = 0; phase < phases - 1; phase++) for (const enemy of enemies()) hit(enemy)
        assert(!state().entrust.run.battle_complete)
        now += 200
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === 5050028 && row.count[0] === 1)) {
                intercepted = true
                throw Error('crisis-perfect-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => {
            for (const enemy of enemies()) hit(enemy)
        }, /crisis-perfect-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        for (const enemy of enemies()) hit(enemy)
        assert(state().entrust.run.battle_complete)
        assert.equal(state().achievements.entries[5050028].value, 1)
        assert(BigInt(state().achievements.entries[5050028].finishTime) > 0n)
        const id = String(state().entrust.run.instance_id),
            receipt = state().crisisDungeons.victories[id]
        assert.equal(receipt.player_mode, 1)
        assert.equal(receipt.hero_deaths, 0)
        assert.equal(crisisAchievementValue(f.tables, state(), [16035, 1]), 1)
        for (const field of ['hero_deaths', 'player_mode']) {
            const copy = structuredClone(state())
            delete copy.crisisDungeons.victories[id][field]
            assert.equal(crisisAchievementValue(f.tables, copy, [16035, 1]), 0, field + ' is not inferred')
        }
        const downed = structuredClone(state()),
            shared = structuredClone(state())
        downed.crisisDungeons.victories[id].hero_deaths = 1
        shared.crisisDungeons.victories[id].player_mode = 2
        assert.equal(crisisAchievementValue(f.tables, downed, [16035, 1]), 0)
        assert.equal(crisisAchievementValue(f.tables, shared, [16035, 1]), 0)
        assert.equal(JSON.parse(disk().state).crisisDungeons.victories[id].hero_deaths, 0)
        const revision = state().crisisDungeons.revision
        f.game.tick(f.session.id, f.session)
        assert.equal(state().crisisDungeons.revision, revision)
        f.call('AchievementReward', { u32: 5050028 })
        f.call('MultiCampaignQuit')
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[5050028].claimed)
        assert.equal(crisisAchievementValue(f.tables, state(), [16035, 1]), 1)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
