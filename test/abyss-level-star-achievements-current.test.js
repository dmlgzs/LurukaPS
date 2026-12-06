import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { configTime } from '../src/shops.js'
import { achievementCatalogue, observeAchievements } from '../src/achievements.js'
import { abyssDataSnapshot } from '../src/abyss-data.js'
import { abyssBattlePlan } from '../src/abyss-battle-config.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'

test('current rotating seventh-floor victory notifies one and three stars atomically and keeps earned goals separate from next-season progress', async () => {
    const f = petModelFixture('abyss-level-star-achievements'),
        encode = f.protocol.encode,
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        seasons = f.tables.get('abbys_time'),
        first = seasons[0],
        next = seasons[1],
        levels = first.level.split('|').map(Number),
        level = f.tables.find('abbys_level', levels[6]),
        goals = [5050001, 5050002]
    let now = configTime(first.startTime) + 60,
        serial = 0
    f.game.clock = () => now
    try {
        assert(
            goals.every((id) => achievementCatalogue(f.tables).rules.get(id).supported),
            '15055 must use the unified condition engine',
        )
        const { abyssLevelStarValue } = await import('../src/abyss-level-star-progress.js')
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [{ task_id: 107016, count: 1 }]
            fundCurrentCombatActors(f.tables, s, { heroes: [101010, 107002] })
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
            s.abyss = {
                modes: { 1: { levels: { 10007: { passed: true } } }, 2: { levels: { 20007: { passed: true } } } },
                rotation: {
                    id: first.id,
                    levels: Object.fromEntries(levels.slice(0, 6).map((id) => [id, { passed: true, star_num: 1 }])),
                },
            }
            new SystemUnlocks(f.tables).prepare(s)
        })
        const actors = [101010, 107002].map((id) => state().player.heros_info.heros.find((h) => h.conf_id === id)),
            request = {
                mode: 3,
                abyss_level: level.id,
                challenge_list: level.dungeonId.split('|').map((id, index) => ({
                    dungeon_id: Number(id),
                    buff_id: Number(
                        f.tables
                            .find('abbys_buff_group', Number(level.buffGroupid.split('|')[index]))
                            .buffList.split('|')[0],
                    ),
                    control: actors[index].guid,
                    heros: [0, 1, 2].map((slot) => ({
                        index: slot,
                        hero: { hero_guid: slot === 0 ? actors[index].guid : '0', pet_guid: '0' },
                    })),
                })),
            }
        f.call('AbyssChallenge', request)
        // Qualified first-half win checkpoint. Only the final half below is
        // played; this does not mark the seventh-floor property passed.
        f.store.transact(f.session.id, now, (s) => {
            s.abyssRun.phase = 'won'
            s.abyssRun.challenges[0].win = true
            s.abyssRun.challenges[0].battle_time = 0
        })
        f.call('AbyssChallengeNext')
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.call('AbyssChallengeRealStart')
        assert.equal(abyssLevelStarValue(f.tables, state(), [15055, 3, 7, 1], now), 0)
        const schema = f.protocol.byName.get('CSProtoAchievementSync').rsp,
            clear = (beforeFinal) => {
                for (let guard = 0; guard < 40; guard++) {
                    const s = state(),
                        run = s.abyssRun
                    if (run.phase === 'won') return []
                    if (run.phase === 'intro') {
                        f.call('AbyssBossIntroDone', { stage_id: run.intro.stage_id })
                        continue
                    }
                    assert.equal(run.phase, 'running')
                    const enemies = Object.values(s.combat.entities).filter(
                        (e) => run.wave_objects.includes(e.object_id) && e.hp > 0,
                    )
                    assert(enemies.length)
                    for (const enemy of enemies) {
                        const definition = enemyDefinition(f.tables, state(), enemy.uuid),
                            view = enemyHpView(definition, enemy.hp),
                            living = Object.values(state().combat.entities).filter(
                                (e) => run.wave_objects.includes(e.object_id) && e.hp > 0,
                            ).length,
                            last =
                                run.wave_index === abyssBattlePlan(f.tables, run.dungeon_id).waves.length - 1 &&
                                living === 1 &&
                                view.phase === (definition.hp_phases?.length ?? 1) - 1
                        now++
                        if (last) beforeFinal?.()
                        const progressBefore = f.store.pending.get(f.session.id)?.state.abyss
                        const packets = f.call('BattleInfoReduce', {
                            base_time: String(now * 1000 + ++serial),
                            uint64_dic: [run.challenges[run.part_index].control, enemy.uuid],
                            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -view.hp } }],
                        })
                        if (state().abyssRun.phase === 'won') return packets
                        const pendingAfter = f.store.pending.get(f.session.id)
                        if (progressBefore && pendingAfter) {
                            assert.strictEqual(
                                pendingAfter.state.abyss,
                                progressBefore,
                                'deferred ordinary hits and waves borrow the sealed level ledger',
                            )
                            borrowedChecks++
                        }
                    }
                }
                assert.fail('one configured final room must settle from actual HP transitions')
            }
        let before,
            sql,
            pending,
            borrowedChecks = 0,
            intercepted = false
        if (state().abyssRun.phase === 'intro')
            f.call('AbyssBossIntroDone', { stage_id: state().abyssRun.intro.stage_id })
        // Actual non-lethal reports, unlike the room-clearing kills below,
        // must exercise the ordinary delayed-save path as well.
        for (let i = 0; i < 2; i++) {
            const s = state(),
                run = s.abyssRun,
                target = Object.values(s.combat.entities).find(
                    (e) => run.wave_objects.includes(e.object_id) && e.hp > 2,
                ),
                borrowed = f.store.pending.get(f.session.id)?.state.abyss,
                saved = disk()
            assert(target)
            now++
            f.call('BattleInfoReduce', {
                base_time: String(now * 1000 + ++serial),
                uint64_dic: [run.challenges[run.part_index].control, target.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1 } }],
            })
            assert.equal(state().abyssRun.phase, 'running')
            assert.deepEqual(disk(), saved, 'non-lethal ordinary reports remain deferred')
            const after = f.store.pending.get(f.session.id)
            assert(after)
            if (borrowed) {
                assert.strictEqual(after.state.abyss, borrowed)
                borrowedChecks++
            }
        }
        f.protocol.encode = function (type, value, ...args) {
            if (
                type === schema &&
                value.achievements.some((row) => goals.includes(row.id) && BigInt(row.finish_time) > 0n)
            ) {
                intercepted = true
                throw Error('abyss-star-goal-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(
            () =>
                clear(() => {
                    before = structuredClone(state())
                    sql = disk()
                    pending = f.store.pending.get(f.session.id)
                }),
            /abyss-star-goal-codec/,
        )
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = clear(),
            notice = packets.find(
                (p) =>
                    p.id === 9900 &&
                    f.protocol.decode(schema, p.payload).achievements.some((a) => goals.includes(a.id)),
            ),
            wire = f.protocol.decode(schema, notice.payload).achievements
        assert.equal(state().abyss.rotation.levels[level.id].star_num, 3)
        assert(borrowedChecks > 0, 'exercise an actual deferred hit without progress-ledger cloning')
        assert.deepEqual(wire.find((a) => a.id === goals[0]).count, [1])
        assert.deepEqual(wire.find((a) => a.id === goals[1]).count, [3])
        const result = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAbyssDungeonEndSync').id)
        assert(
            result >= 0 && packets.indexOf(notice) > result,
            'publish goal completion after authoritative room settlement',
        )
        assert.equal(JSON.parse(disk().state).abyss.rotation.levels[level.id].star_num, 3)
        const partial = structuredClone(state())
        partial.abyss.rotation.levels[level.id].star_num = 2
        assert.equal(abyssLevelStarValue(f.tables, partial, [15055, 3, 7, 3], now), 2)
        for (const id of goals) delete partial.achievements.entries[id]
        observeAchievements(f.tables, partial, now, new Set(goals))
        assert(partial.achievements.entries[goals[0]].finishTime > 0)
        assert.equal(partial.achievements.entries[goals[1]].value, 2)
        assert.equal(partial.achievements.entries[goals[1]].finishTime, 0)
        partial.abyss.rotation.levels[level.id].passed = false
        assert.equal(abyssLevelStarValue(f.tables, partial, [15055, 3, 7, 1], now), 0)
        assert.equal(
            abyssLevelStarValue(f.tables, state(), [15055, 3, 7, 3]),
            null,
            'a rotating source never falls back to machine time',
        )
        const boundary = configTime(next.startTime) + 1,
            current = abyssDataSnapshot(f.tables, state(), boundary)
        assert.equal(current.rotation_id, next.id)
        assert(current.rotation_mode_info.every((row) => !row.passed && row.star_num === 0))
        assert.equal(
            abyssLevelStarValue(f.tables, state(), [15055, 3, 7, 3], boundary),
            3,
            'a permanent goal can still use its known historical season definition',
        )
        const future = structuredClone(state()),
            unknown = structuredClone(state())
        future.abyss.rotation = { id: next.id, levels: { [next.level.split('|')[6]]: { passed: true, star_num: 3 } } }
        assert.equal(abyssLevelStarValue(f.tables, future, [15055, 3, 7, 3], now), 0)
        unknown.abyss.rotation.id = 999999
        assert.equal(abyssLevelStarValue(f.tables, unknown, [15055, 3, 7, 3], now), null)
        for (const id of goals) f.call('AchievementReward', { u32: id })
        f.call('AbyssChallengeQuit')
        now = boundary
        f.call('EnterGame', { open_id: f.name }, {})
        assert(goals.every((id) => state().achievements.entries[id].claimed))
        const empty = structuredClone(state())
        empty.abyss.rotation = { id: next.id, levels: {} }
        const terminal = structuredClone(empty.achievements.entries)
        observeAchievements(f.tables, empty, now, new Set(goals))
        assert.deepEqual(
            empty.achievements.entries,
            terminal,
            'earned lifetime goals survive a genuine new-season empty record',
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
