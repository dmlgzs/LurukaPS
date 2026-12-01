import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { configTime } from '../src/shops.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { journeyModel, observeJourney } from '../src/journey.js'
import { journeyAbyssStars } from '../src/journey-abyss-stars.js'

function clearRoom(f, beforeHit) {
    for (let guard = 0; guard < 100; guard++) {
        let state = f.state()
        if (state.abyssRun.phase === 'won') return
        if (state.abyssRun.phase === 'intro') {
            f.call('AbyssBossIntroDone', { stage_id: state.abyssRun.intro.stage_id })
            continue
        }
        const run = state.abyssRun
        assert.equal(run.phase, 'running')
        const enemies = Object.values(state.combat.entities).filter(
            (e) => run.wave_objects.includes(e.object_id) && e.hp > 0,
        )
        assert(enemies.length > 0)
        for (const enemy of enemies) {
            state = f.state()
            f.time.now++
            beforeHit?.()
            f.call('BattleInfoReduce', {
                base_time: String(f.time.now * 1000),
                uint64_dic: [state.abyssRun.challenges[state.abyssRun.part_index].control, enemy.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -enemy.hp } }],
            })
            assert.equal(f.state().combat.entities[enemy.uuid].hp, 0)
        }
    }
    assert.fail('current room must settle from actual enemy deaths')
}

test('current rotating abyss victory credits mode stars once, rolls back failure and isolates the next season', () => {
    const f = petModelFixture('journey-abyss-stars-current'),
        { tables, protocol } = f,
        season = tables.get('abbys_time')[0],
        next = tables.get('abbys_time')[1],
        level = tables.find('abbys_level', 101006),
        time = { now: configTime(season.startTime) + 60 },
        encode = protocol.encode
    f.time = time
    f.game.clock = () => time.now
    try {
        for (const id of [101010, 107002]) f.call('GMCommand', modelCommand('give', [1, id, 1]))
        f.owned(500001)
        f.store.transact(f.session.id, 0, (state) => {
            // Qualified predecessor records isolate one real current level;
            // these are not claimed as five played clears or earned rewards.
            state.tasks = []
            state.taskRecords = [{ task_id: 107016, count: 1 }]
            Object.assign(state.world, tables.position(tables.find('world_borthpos', 20005)))
            state.abyss = {
                modes: { 1: { levels: { 10007: { passed: true } } }, 2: { levels: { 20007: { passed: true } } } },
                rotation: { id: season.id, levels: {} },
            }
            for (const id of String(season.level).split('|').map(Number).slice(0, 5))
                state.abyss.rotation.levels[id] = { passed: true, star_num: 3 }
            // A foreign level in the rotation ledger cannot add mode stars.
            state.abyss.rotation.levels[10001] = { passed: true, star_num: 3 }
            new SystemUnlocks(tables).prepare(state)
        })
        const model = journeyModel(tables)
        assert.equal(model.byKind.get(13124).length, 6)
        assert(model.byKind.get(13124).every((row) => row.supported))
        assert.equal(journeyAbyssStars(tables, f.state(), 3, time.now), 15)
        assert.equal(journeyAbyssStars(tables, f.state(), 3), null, 'no wall-clock selection for pure callers')
        const heroes = [101010, 107002].map((id) => f.state().player.heros_info.heros.find((h) => h.conf_id === id)),
            pet = f.state().pets.find((p) => p.config_id === 500001)
        f.call('AbyssChallenge', {
            mode: 3,
            abyss_level: level.id,
            challenge_list: level.dungeonId.split('|').map((id, index) => ({
                dungeon_id: Number(id),
                buff_id: Number(
                    tables.find('abbys_buff_group', Number(level.buffGroupid.split('|')[index])).buffList.split('|')[0],
                ),
                control: heroes[index].guid,
                heros: [0, 1, 2].map((slot) => ({
                    index: slot,
                    hero: {
                        hero_guid: slot === 0 ? heroes[index].guid : '0',
                        pet_guid: slot === 0 && index === 0 ? pet.guid : '0',
                    },
                })),
            })),
        })
        const start = () => {
            f.call('MultiCampaignPlayerLoaded')
            f.call('StartDungeonClientOk')
            f.call('AbyssChallengeRealStart')
        }
        start()
        clearRoom(f)
        assert.equal(journeyAbyssStars(tables, f.state(), 3, time.now), 15, 'first room does not complete the level')
        const partial = structuredClone(f.state())
        assert.equal(partial.journey.targets[5040307].value, 0)
        assert.equal(partial.journey.targets[5040307].complete, false)
        observeJourney(tables, partial, [13124], configTime(next.startTime) + 60)
        assert.equal(journeyAbyssStars(tables, partial, 3, configTime(next.startTime) + 60), 0)
        assert.equal(partial.journey.targets[5040307].value, 0, 'incomplete progress cannot mix seasons')
        assert.equal(partial.journey.targets[5040307].complete, false)
        f.call('AbyssChallengeNext')
        start()
        const endType = protocol.byName.get('CSProtoAbyssDungeonEndSync').rsp
        protocol.encode = function (name, value) {
            if (name === endType && value.last_dungeon) throw Error('abyss-star settlement rollback')
            return encode.call(this, name, value)
        }
        let lastBefore
        assert.throws(
            () =>
                clearRoom(f, () => {
                    lastBefore = f.state()
                }),
            /abyss-star settlement rollback/,
        )
        protocol.encode = encode
        assert.deepEqual(f.state().abyss, lastBefore.abyss)
        assert.deepEqual(f.state().combat, lastBefore.combat)
        assert.deepEqual(f.state().journey, lastBefore.journey)
        clearRoom(f)
        assert.equal(f.state().abyss.rotation.levels[level.id].star_num, 3)
        assert.equal(journeyAbyssStars(tables, f.state(), 3, time.now), 18)
        // Battle packets defer general journey observation. The next ordinary
        // request must notice star facts even without an Abyss request name.
        const packets = f.call('GachaData'),
            sync = protocol.byName.get('SCProtoJourneySync'),
            target = protocol
                .decode(sync.rsp, packets.find((p) => p.id === sync.id).payload)
                .journey_target.find((row) => row.target_id === 5040307)
        assert.equal(target.target_progress[0].condition_val, 1)
        assert.equal(target.target_reward_status, 1)
        assert(packets.findIndex((p) => p.id === sync.id) < packets.findIndex((p) => p.id === 9700))
        assert(!f.call('GachaData').some((p) => p.id === sync.id), 'stable facts do not repeat the journey snapshot')
        const terminal = structuredClone(f.state())
        observeJourney(tables, terminal, [13124], configTime(next.startTime) + 60)
        assert.equal(terminal.journey.targets[5040307].complete, true, 'confirmed lifetime goal remains completed')
        assert.equal(journeyAbyssStars(tables, terminal, 3, configTime(next.startTime) + 60), 0)
        f.store.flushPending()
        const saved = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert.equal(saved.journey.targets[5040307].value, 1)
        assert.equal(saved.journey.targets[5040307].complete, true)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
