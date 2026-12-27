import test from 'node:test'
import assert from 'node:assert/strict'
import { abyssFixture } from './abyss-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
test('11456 crossing the permanent star threshold refreshes only the relevant 10400 card before settlement', () => {
    const f = abyssFixture('abyss-activity-current')
    try {
        // Only qualify the previous two-star record. Fight this floor with
        // current encounter groups; do not use the retired ActivityGet alias.
        f.store.transact(f.session.id, 0, (s) => {
            const levels = Object.fromEntries(
                f.tables
                    .find('abbys_mode', 1)
                    .level.split('|')
                    .map((id) => [id, { passed: true, star_num: 2 }]),
            )
            s.abyss = { modes: { 1: { levels } } }
            const initial = f.game.activities.snapshot(s, f.time.now).activitys.find((a) => a.id === 70002)
            assert.equal(initial.rewards[0].state, 0)
        })
        const owned = () => f.state().player.heros_info.heros.filter((hero) => hero.conf_id === 101003).length
        assert.equal(owned(), 0)
        f.call('AbyssChallenge', f.request(1, 10007))
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        f.call('AbyssChallengeRealStart')
        let won
        for (let i = 0; i < 6 && !won; i++) {
            if (f.state().abyssRun.phase === 'intro')
                f.call('AbyssBossIntroDone', { stage_id: f.state().abyssRun.intro.stage_id })
            const state = f.state(),
                run = state.abyssRun
            const enemies = Object.values(state.combat.entities).filter(
                (e) => run.wave_objects.includes(e.object_id) && e.hp > 0,
            )
            assert(enemies.length)
            const report = {
                base_time: String(++f.time.now * 1000),
                uint64_dic: [run.challenges[0].control, ...enemies.map((e) => e.uuid)],
                battle_info: enemies.map((e, j) => ({
                    hurt_info: { from_id: '1', tar_id: String(j + 2), hp_change: -e.hp },
                })),
            }
            const encode = f.p.encode
            try {
                f.p.encode = function (type, ...args) {
                    if (type === f.p.byId.get(10400).rsp) throw Error('activity-star-sync')
                    return encode.call(this, type, ...args)
                }
                f.call('BattleInfoReduce', report)
                assert.equal(f.state().abyss.modes[1].levels[10007].star_num, 2)
                continue
            } catch (error) {
                assert.match(error.message, /activity-star-sync/)
                assert.deepEqual(f.state(), state)
            } finally {
                f.p.encode = encode
            }
            won = f.call('BattleInfoReduce', report)
        }
        assert.equal(f.state().abyssRun.phase, 'won')
        assert.deepEqual(
            won.map((p) => p.id).filter((id) => [11456, 10400, 11461].includes(id)),
            [11456, 10400, 11461],
        )
        const update = f.decode(won, 'CSProtoActivitySync')
        assert.deepEqual(
            update.activitys.map((a) => a.id),
            [70002],
        )
        assert.deepEqual(
            update.activitys[0].rewards.map((r) => [r.id, r.val, r.state]),
            [[7000201, 1, 1]],
        )
        assert.equal(owned(), 0)
        f.call('AbyssChallengeQuit')
        const claim = () => f.call('ActivityReward', { activity_id: 70002, reward_id_list: [7000201] })
        const paid = claim()
        assert.equal(owned(), 1)
        assert.equal(f.decode(paid, 'CSProtoActivitySync').activitys.find((a) => a.id === 70002).rewards[0].state, 2)
        assert.deepEqual(f.decode(claim(), 'CSProtoActivityReward').rewards, [])
    } finally {
        f.store.close()
    }
})

test('11451 enters the next cleared-mode level without 11463 and preserves the original return point', () => {
    const f = abyssFixture('abyss-next-level-current')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.abyss = { modes: { 1: { levels: { 10001: { passed: true, star_num: 2 } }, starClaims: [] } } }
        })
        f.call('AbyssChallenge', f.request(1, 10002))
        const entry = structuredClone(f.state().abyssRun.return_world)
        const next = f.request(1, 10003)
        const old = f.state().abyssRun.challenges[0]
        next.challenge_list[0].heros = old.heros.map(({ index, hero }) => ({ index, hero }))
        next.challenge_list[0].control = old.control
        const advance = () => f.call('AbyssChallenge', next)
        assert.throws(advance, { code: ErrorCode.AbyssLocatedMapLimit })
        // Saved final settlement only. Do not replay earlier levels or grant rewards.
        f.store.transact(f.session.id, 0, (s) => {
            const run = s.abyssRun
            run.phase = 'won'
            run.challenges[0].win = true
            run.end_time = f.time.now
            Object.assign(s.abyss.modes[1].levels[10002], {
                passed: true,
                star_num: 3,
                challenge_list: structuredClone(run.challenges),
            })
        })
        const before = structuredClone(f.state())
        assert.throws(() => f.call('AbyssChallenge', f.request(1, 10004)), {
            code: ErrorCode.AbyssInvalidChallengeLevel,
        })
        assert.deepEqual(f.state(), before)
        const encode = f.p.encode
        try {
            f.p.encode = function (type, ...args) {
                if (type === f.p.byId.get(11460).rsp) throw Error('next-level-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(advance, /next-level-codec/)
        } finally {
            f.p.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = advance()
        const state = f.state(),
            run = state.abyssRun
        assert.equal(run.level_id, 10003)
        assert.equal(run.dungeon_id, 34780)
        assert.equal(run.phase, 'ready')
        assert.equal(run.instance_id, before.abyssRun.instance_id + 1)
        assert.deepEqual(run.return_world, entry)
        assert.deepEqual(run.return_party, before.abyssRun.return_party)
        assert.deepEqual(state.abyss.modes[1].levels[10002], before.abyss.modes[1].levels[10002])
        assert.equal(state.abyss.modes[1].levels[10003].passed, false)
        assert.equal(state.player.group_mgrs.filter((g) => g.type === 7).length, 1)
        assert.equal(run.challenges[0].control, old.control)
        const maps = packets
            .filter((p) => p.id === 9103)
            .map((p) => f.p.decode('WorldMapNotify', p.payload))
            .filter((m) => [49, 256].includes(m.cmd))
        assert.deepEqual(
            maps.map((m) => m.map_id),
            [run.map_id],
        )
        assert(packets.some((p) => p.id === 11460))
        assert(!packets.some((p) => p.id === 11461))
        assert.throws(advance, { code: ErrorCode.AbyssLocatedMapLimit })
        f.call('AbyssChallengeQuit')
        assert.equal(f.state().world.map_id, entry.map_id)
        assert.deepEqual(f.state().world.pos, entry.pos)
    } finally {
        f.store.close()
    }
})
function enter(f) {
    f.store.transact(f.session.id, 0, (s) => {
        s.abyss = { modes: { 1: { levels: { 10007: { passed: true, star_num: 3 } }, starClaims: [] } } }
    })
    return f.call('AbyssChallenge', f.request(2, 20001))
}
function clearRoom(f) {
    let packets
    let reportMs = f.time.now * 1000
    while (f.state().abyssRun.phase === 'running') {
        const s = f.state(),
            run = s.abyssRun,
            targets = Object.values(s.combat.entities).filter((x) => run.wave_objects.includes(x.object_id) && x.hp > 0)
        assert(targets.length > 0)
        for (const target of targets) {
            packets = f.call('BattleInfoReduce', {
                // The next wave activates after the previous report in this same second.
                base_time: String((reportMs += 10)),
                uint64_dic: [
                    run.heroes.find((x) => x.guid === run.challenges[run.part_index].control).guid,
                    target.uuid,
                ],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -target.hp } }],
            })
            const after = f.state()
            assert(
                after.abyssRun.phase !== 'running' ||
                    after.abyssRun.wave_index !== run.wave_index ||
                    after.combat.entities[target.uuid]?.hp < target.hp,
                'a current wave report must reduce HP or advance the room',
            )
        }
    }
    return packets
}
test('11458 requires actual room victory, loads the table-defined next scene/team, and only the last room completes a two-part level', () => {
    const f = abyssFixture('abyss-next')
    try {
        const owned = f.state().player.group_mgrs.find((x) => x.type === 1)
        enter(f)
        assert.throws(
            () => f.call('AbyssChallengeNext'),
            (e) => e.code === ErrorCode.AbyssInvalidChallengeLevel,
        )
        f.call('AbyssChallengeRealStart')
        f.time.now += 80
        const first = clearRoom(f),
            completed = f.state().abyssRun,
            firstEnd = f.decode(first, 'CSProtoAbyssDungeonEndSync')
        assert.equal(firstEnd.last_dungeon, false)
        assert.equal(firstEnd.state, 3)
        assert.equal(f.state().abyss.modes[2].levels[20001].passed, false)
        const packets = f.call('AbyssChallengeNext'),
            second = f.state().abyssRun,
            map = f.decode(packets, 'CSProtoWorldMapSync')
        assert.equal(second.part_index, 1)
        assert.equal(second.phase, 'ready')
        assert.equal(second.dungeon_id, completed.rooms[1].dungeon_id)
        assert.equal(map.map_id, completed.rooms[1].map_id)
        assert.notEqual(map.map_id, completed.map_id)
        assert.equal(second.total_battle_time, 80)
        assert.equal(f.state().player.group_mgrs.find((x) => x.type === 7).cur_group, 2)
        assert.equal(
            f.state().player.group_mgrs.find((x) => x.type === 7).groups[1].control,
            second.challenges[1].control,
        )
        assert.notEqual(second.challenges[0].control, second.challenges[1].control)
        assert(
            packets.findIndex((x) => x.id === 11460) <
                packets.findIndex(
                    (x) =>
                        x.id === 9103 && f.p.decode(f.p.byName.get('CSProtoWorldMapSync').rsp, x.payload).cmd === 256,
                ),
        )
        assert.equal(f.state().combat.map_id, second.map_id)
        assert(Object.values(f.state().combat.entities).every((x) => x.hp === x.max_hp && x.hp > 0))
        const before = f.state().abyssRun
        f.call('AbyssChallengeNext')
        assert.deepEqual(f.state().abyssRun, before)
        f.call('AbyssChallengeRealStart')
        f.time.now += 90
        const last = clearRoom(f),
            end = f.decode(last, 'CSProtoAbyssDungeonEndSync')
        assert.equal(end.last_dungeon, true)
        assert.equal(end.total_cost_time, 170)
        assert.equal(end.star, 3)
        assert.equal(f.state().abyss.modes[2].levels[20001].passed, true)
        assert(f.state().abyss.modes[2].levels[20001].challenge_list.every((x) => x.win))
        assert.deepEqual(
            f.state().player.group_mgrs.find((x) => x.type === 1),
            owned,
        )
        assert.throws(
            () => f.call('AbyssChallengeNext'),
            (e) => e.code === ErrorCode.AbyssInvalidChallengeLevel,
        )
    } finally {
        f.store.close()
    }
})
test('11458 next scene encoding failure retains the won room, cumulative time and unmodified second team', () => {
    const f = abyssFixture('abyss-next-codec')
    try {
        enter(f)
        f.call('AbyssChallengeRealStart')
        f.time.now += 25
        clearRoom(f)
        const before = f.state(),
            encode = f.p.encode.bind(f.p),
            type = f.p.byName.get('CSProtoWorldMapSync').rsp
        f.p.encode = (t, v) => {
            if (t === type) throw Error('abyss next codec')
            return encode(t, v)
        }
        assert.throws(() => f.call('AbyssChallengeNext'), /abyss next codec/)
        f.p.encode = encode
        assert.deepEqual(f.state(), before)
        f.call('AbyssChallengeNext')
        assert.equal(f.state().abyssRun.part_index, 1)
    } finally {
        f.store.close()
    }
})
test('11458 SQLite resumes a won first room and retains the second-room identity after transition and reconnect', () => {
    const parent = path.resolve(os.tmpdir()),
        dir = fs.mkdtempSync(path.join(parent, 'abyss-next-')),
        file = path.join(dir, 'state.sqlite')
    let f = abyssFixture('abyss-next-sql', file)
    try {
        enter(f)
        f.call('AbyssChallengeRealStart')
        f.time.now += 25
        clearRoom(f)
        const first = f.state().abyssRun
        f.store.close()
        f = abyssFixture('abyss-next-sql', file, true)
        f.time.now += 25
        assert.equal(f.state().abyssRun.phase, 'won')
        f.call('AbyssChallengeNext')
        const next = f.state().abyssRun
        assert.equal(next.total_battle_time, 25)
        assert.equal(next.part_index, 1)
        f.store.close()
        f = abyssFixture('abyss-next-sql', file, true)
        assert.equal(f.state().world.map_id, next.map_id)
        assert.notEqual(f.state().world.map_id, first.map_id)
        assert.equal(f.state().abyssRun.phase, 'ready')
        assert.equal(f.state().player.group_mgrs.find((x) => x.type === 7).cur_group, 2)
        const callback = f.call('EnterDungeonScene', { scene_id: next.map_id })
        assert.equal(f.decode(callback, 'CSProtoWorldMapSync').map_id, next.map_id)
        assert.equal(f.state().abyss.modes[2].levels[20001].passed, false)
    } finally {
        f.store.close()
        if (path.dirname(path.resolve(dir)) !== parent || !path.basename(dir).startsWith('abyss-next-'))
            throw Error('Unexpected cleanup target')
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
