import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { configTime } from '../src/shops.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { abyssRoute } from '../src/abyss-catalog.js'
import { abyssBattlePlan } from '../src/abyss-battle-config.js'
import { abyssHeroGuid, abyssPetGuid } from '../src/abyss-roster.js'
import { recoverRetiredAbyssRun } from '../src/abyss-source-recovery.js'
import { ErrorCode } from '../src/error-codes.js'
import { parseRewards } from '../src/rewards.js'

function fixture(name, levelId = 101001) {
    const f = petModelFixture(name),
        season = f.tables.get('abbys_time')[0],
        time = { now: configTime(season.startTime) + 60 },
        level = f.tables.find('abbys_level', levelId)
    f.game.clock = () => time.now
    for (const id of [101010, 107002]) f.call('GMCommand', modelCommand('give', [1, id, 1]))
    f.owned(500001)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = [{ task_id: 107016, count: 1 }]
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
        // Qualify the entry only. These predecessor fixtures are not simulated
        // victories and are never claimed as earned rewards by this test.
        s.abyss = { modes: { 1: { levels: { 10007: { passed: true } } }, 2: { levels: { 20007: { passed: true } } } } }
        const predecessor = Number(level.condition.split('#')[1])
        if (predecessor) s.abyss.rotation = { id: season.id, levels: { [predecessor]: { passed: true } } }
        new SystemUnlocks(f.tables).prepare(s)
    })
    const heroes = [101010, 107002].map((id) => f.state().player.heros_info.heros.find((h) => h.conf_id === id)),
        pet = f.state().pets.find((p) => p.config_id === 500001),
        request = {
            mode: level.mode,
            abyss_level: levelId,
            challenge_list: level.dungeonId.split('|').map((id, index) => ({
                dungeon_id: Number(id),
                buff_id: Number(
                    f.tables
                        .find('abbys_buff_group', Number(level.buffGroupid.split('|')[index]))
                        .buffList.split('|')[0],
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
        },
        decode = (packets, name) => {
            const entry = f.protocol.byName.get(name),
                packet = packets.find((p) => p.id === entry.id)
            assert(packet, name + ' packet missing')
            return f.protocol.decode(entry.rsp, packet.payload)
        }
    return { ...f, time, request, level, decode }
}
test('11451 snapshots favor for the selected abyss carrier without copying the ordinary team binding', () => {
    const f = fixture('abyss-favor-carrier')
    try {
        const [first, second] = f.request.challenge_list
        const pet = first.heros[0].hero.pet_guid
        f.call('WearPet', { hero_guid: second.control, pet_guid: pet })
        f.call('AbyssChallenge', f.request)
        const state = f.state(),
            run = state.abyssRun
        const bonus = (part) =>
            run.heroAttrs[run.challenges[part].control].modules.find((m) => m.module_type === 11).sub_modules[0].attrs
                .attrs
        assert.equal(bonus(0).find((row) => row.attr_id === 2005).attr_val, '40')
        assert.deepEqual(bonus(1), [])
        assert.equal(state.pets.find((p) => p.guid === pet).hero_id, second.control)
    } finally {
        f.store.close()
    }
})
function seedRotation(f, clears, peak) {
    const [season, next] = f.tables.get('abbys_time')
    const priorIds = season.level.split('|').map(Number),
        ids = next.level.split('|').map(Number)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = f.tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
        new SystemUnlocks(f.tables).prepare(s)
        const all = (mode) =>
            Object.fromEntries(
                f.tables
                    .find('abbys_mode', mode)
                    .level.split('|')
                    .map((id) => [id, { passed: true, star_num: 3 }]),
            )
        s.abyss.modes = { 1: { levels: all(1) }, 2: { levels: all(2) } }
        const levels = Object.fromEntries(
            priorIds.slice(0, clears).map((id) => [id, { passed: true, star_num: 3, pass_level_reward_flag: true }]),
        )
        for (const i of [0, clears - 1]) {
            const rooms = f.tables.find('abbys_level', priorIds[i]).dungeonId.split('|').map(Number)
            levels[priorIds[i]].challenge_list = f.request.challenge_list.map((_, j) => ({
                ...structuredClone(f.request.challenge_list[i === 0 ? 1 - j : j]),
                dungeon_id: rooms[j],
                win: true,
                battle_time: 20,
            }))
            for (const part of levels[priorIds[i]].challenge_list) {
                part.control = abyssHeroGuid(part.control)
                for (const { hero } of part.heros) {
                    if (hero.hero_guid !== '0') hero.hero_guid = abyssHeroGuid(hero.hero_guid)
                    if (hero.pet_guid !== '0') hero.pet_guid = abyssPetGuid(hero.pet_guid)
                }
            }
        }
        s.abyss.rotation = { id: season.id, levels, starClaims: [3] }
        if (peak) s.abyss.maxRotation3starCount = peak
    })
    return { ids, season, next }
}

test('rotation carry on login uses the historical peak and the highest real winning party without granting rewards', () => {
    const f = fixture('abyss-carry-login')
    try {
        const { ids, next } = seedRotation(f, 6, 7)
        f.time.now = configTime(next.startTime)
        const session = {},
            call = (name, data = {}) => f.call(name, data, session)
        const login = () => f.call('EnterGame', { open_id: f.name }, session)
        const item = parseRewards(f.tables.find('abbys_level', ids[0]).levelReward)[0]
        const before = amount(f.state(), item.itemid)
        const full = f.decode(login(), 'SCProtoAbyssData')
        assert.equal(full.rotation_id, next.id)
        assert.equal(full.max_rotation_3star_count, 7)
        assert.equal(full.inherit_notify_flag, true)
        assert.equal(full.rotation_mode_info.at(-1).cur_level, ids[3])
        assert.equal(full.rotation_mode_info.filter((row) => row.passed).length, 4)
        for (const row of full.rotation_mode_info) {
            if (!row.passed) {
                assert.equal(row.task_tags_list?.length ?? 0, 0)
                continue
            }
            assert.deepEqual(
                row.task_tags_list.map((tag) => tag.status),
                [2, 2, 2],
            )
            assert(!row.task_tags_list.some((tag) => tag.tag_progress))
            assert.equal(f.state().abyss.rotation.levels[row.cur_level].task_tags_list, undefined)
        }
        assert.equal(full.last_rotation_heros[0].control, f.request.challenge_list[0].control)
        const first = full.rotation_mode_info.find((row) => row.cur_level === ids[0])
        assert.equal(
            first.challenge_list[0].dungeon_id,
            Number(f.tables.find('abbys_level', ids[0]).dungeonId.split('|')[0]),
        )
        assert.equal(first.challenge_list[0].heros[0].hero.pet_guid, f.request.challenge_list[0].heros[0].hero.pet_guid)
        assert(first.challenge_list.every((row) => !row.win && !row.buff_id && !row.battle_time))
        assert.equal(amount(f.state(), item.itemid), before)
        const view = call('AbyssGlobalView', { clear_inherit_flag: true })
        const summary = f.decode(view, 'CSProtoAbyssGlobalView')
        assert.deepEqual([summary.cur_level, summary.total_star, summary.inherit_notify_flag], [4, 12, false])
        assert.deepEqual(
            f.decode(view, 'SCProtoAbyssData').rotation_mode_info.map((row) => row.cur_level),
            ids,
        )
        const claimed = f.decode(call('AbyssGetPassReward', { mode: 3 }), 'CSProtoAbyssGetPassReward')
        assert.deepEqual(
            claimed.level_info.map((r) => r.cur_level),
            ids.slice(0, 4),
        )
        assert(claimed.level_info.every((row) => row.task_tags_list.filter((tag) => tag.status === 2).length === 3))
        assert(amount(f.state(), item.itemid) > before)
        const stars = f.decode(call('AbyssGetStarReward', { mode: 3 }), 'CSProtoAbyssGetStarReward')
        assert.deepEqual(
            stars.reward_info.reward_list.map((r) => r.stage_num),
            [3, 6, 9, 12],
        )
        const paid = structuredClone(f.state().abyss)
        const newSession = {}
        f.call('EnterGame', { open_id: f.name }, newSession)
        assert.deepEqual(f.state().abyss, paid)
        assert.throws(() => f.call('AbyssGetPassReward', { mode: 3 }, newSession), {
            code: ErrorCode.AbyssPassedRewardAlready,
        })
        const target = f.tables.find('abbys_level', ids[4])
        const challenge_list = full.rotation_mode_info.find((r) => r.cur_level === target.id).challenge_list
        const enter = () => f.call('AbyssChallenge', { mode: 3, abyss_level: target.id, challenge_list }, newSession)
        assert.throws(enter, { code: ErrorCode.AbyssInvalidTroop })
        assert.deepEqual(f.state().abyss, paid)
        for (const [i, group] of target.buffGroupid.split('|').entries()) {
            challenge_list[i].buff_id = Number(f.tables.find('abbys_buff_group', Number(group)).buffList.split('|')[0])
        }
        enter()
        assert.equal(f.state().abyssRun.level_id, target.id)
        assert.equal(f.state().abyssRun.part_index, 0)
        assert(!f.state().abyss.rotation.levels[target.id].passed)
    } finally {
        f.store.close()
    }
})

test('rotation carry online commits only after encoding and uses the table six-clear tier once', () => {
    const f = fixture('abyss-carry-online')
    try {
        const { ids, season, next } = seedRotation(f, 6)
        const session = {}
        f.time.now = configTime(season.endTime) - 1
        f.call('EnterGame', { open_id: f.name }, session)
        f.time.now++
        const preview = f.decode(f.call('AbyssData', {}, session), 'CSProtoAbyssData')
        assert.equal(preview.rotation_id, next.id)
        assert.equal(preview.rotation_mode_info.filter((row) => row.passed).length, 3)
        assert.equal(f.state().abyss.rotation.id, season.id)
        const tick = () => f.game.tick(session.id, session)
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11450).rsp) throw Error('carry-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(tick, /carry-codec/)
            assert.equal(f.state().abyss.rotation.id, season.id)
        } finally {
            f.protocol.encode = encode
        }
        const frames = tick(),
            view = f.decode(frames, 'SCProtoAbyssGlobalView')
        assert.deepEqual(
            [view.rotation_id, view.cur_level, view.total_star, view.inherit_notify_flag],
            [next.id, 3, 9, true],
        )
        assert.equal(f.decode(frames, 'SCProtoAbyssData').rotation_mode_info.at(-1).cur_level, ids[2])
        assert.deepEqual(Object.keys(f.state().abyss.rotation.levels).map(Number), ids.slice(0, 3))
        assert.deepEqual(f.state().abyss.rotation.starClaims, [])
        assert.equal(f.state().abyss.maxRotation3starCount, 6)
        assert(!tick().some((p) => p.id === 11455))
    } finally {
        f.store.close()
    }
})
test('online rotation notice invalidates old teams before the new list, survives encode failure and keeps same-season teams', () => {
    const f = petModelFixture('abyss-rotation-notice')
    try {
        const [old, fresh] = f.tables.get('abbys_time')
        let now = configTime(old.endTime) - 1
        f.game.clock = () => now
        const session = {}
        f.call('EnterGame', { open_id: f.name }, session)
        const tick = () => f.game.tick(session.id, session).filter((p) => p.id === 11450 || p.id === 11455)
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        assert.deepEqual(tick(), [])
        now++
        const encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(11455).rsp) throw Error('rotation-notice-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(tick, /rotation-notice-codec/)
        } finally {
            f.protocol.encode = encode
        }
        const frames = tick()
        assert.deepEqual(
            frames.map((p) => p.id),
            [11455, 11450],
        )
        assert.equal(decode(frames[0]).rotation_id, fresh.id)
        assert.deepEqual(
            decode(frames[1]).rotation_mode_info.map((r) => r.cur_level),
            fresh.level.split('|').map(Number),
        )
        assert.deepEqual(tick(), [])
        now = configTime(fresh.endTime)
        const extended = tick()
        assert.deepEqual(
            extended.map((p) => p.id),
            [11450],
        )
        assert(decode(extended[0]).rotation_mode_end_time > now)
        assert.deepEqual(tick(), [])
    } finally {
        f.store.close()
    }
})
test('rotation boundary closes an idle old room once without an empty 11456 or a new-season receipt', () => {
    const f = fixture('abyss-end-live')
    try {
        const [season, next] = f.tables.get('abbys_time')
        const end = configTime(season.endTime)
        f.time.now = end - 2
        f.call('AbyssChallenge', f.request)
        start(f)
        if (f.state().abyssRun.phase === 'intro')
            f.call('AbyssBossIntroDone', { stage_id: f.state().abyssRun.intro.stage_id })
        assert.equal(f.state().abyssRun.phase, 'running')
        const saved = structuredClone(f.state().abyss.rotation)
        f.time.now = end
        const tick = () => f.game.tick(f.session.id, f.session)
        const encode = f.protocol.encode
        f.protocol.encode = function (type, data, ...args) {
            if (type === f.protocol.byId.get(11450).rsp) throw Error('rotation-refresh-codec')
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(tick, /rotation-refresh-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.equal(f.state().abyssRun.phase, 'running')
        const frames = tick()
        assert.equal(f.decode(frames, 'CSProtoAbyssDungeonEndSync').state, 4)
        assert(!frames.some((p) => p.id === 11456))
        const fresh = f.decode(frames, 'SCProtoAbyssData')
        assert.equal(fresh.rotation_id, next.id)
        assert(fresh.rotation_mode_info.every((x) => !x.passed && !x.star_num))
        assert.deepEqual(f.state().abyss.rotation, saved)
        assert(!tick().some((p) => p.id === 11461))
        assert.throws(() => f.call('AbyssChallengeRetry'), { code: ErrorCode.AbyssRotationChange })
        f.call('AbyssChallengeQuit')
        assert(!f.state().abyssRun)
    } finally {
        f.store.close()
    }
})
test('rotation boundary extends an unchanged offline season without defeating the current party', () => {
    const f = fixture('abyss-end-extended', 101101)
    try {
        const season = f.tables.get('abbys_time').at(-1)
        const end = configTime(season.endTime)
        f.time.now = end - 2
        f.call('AbyssChallenge', f.request)
        start(f)
        if (f.state().abyssRun.phase === 'intro')
            f.call('AbyssBossIntroDone', { stage_id: f.state().abyssRun.intro.stage_id })
        const startTime = f.state().abyssRun.real_start_time
        f.time.now = end
        const frames = f.game.tick(f.session.id, f.session)
        assert(!frames.some((p) => p.id === 11461))
        const refresh = f.decode(frames, 'SCProtoAbyssData')
        assert.equal(refresh.rotation_id, season.id)
        assert(refresh.rotation_mode_end_time > end)
        const run = f.state().abyssRun
        assert.equal(run.rotation_end, refresh.rotation_mode_end_time)
        assert.equal(run.real_start_time, startTime)
        assert.equal(run.phase, 'running')
        assert(!f.game.tick(f.session.id, f.session).some((p) => p.id === 11450))
    } finally {
        f.store.close()
    }
})
function start(f) {
    f.call('MultiCampaignPlayerLoaded')
    f.call('StartDungeonClientOk')
    assert.equal(f.state().abyssRun.phase, 'ready')
    f.call('AbyssChallengeRealStart')
}
function completeRoom(f, pet = false) {
    let ends = []
    for (let iteration = 0; iteration < 5; iteration++) {
        let state = f.state(),
            run = state.abyssRun
        if (run.phase === 'won') return ends
        if (run.phase === 'intro') f.call('AbyssBossIntroDone', { stage_id: run.intro.stage_id })
        state = f.state()
        run = state.abyssRun
        assert.equal(run.phase, 'running')
        const enemies = Object.values(state.combat.entities).filter(
            (e) => run.wave_objects.includes(e.object_id) && e.hp > 0,
        )
        assert(enemies.length, 'actual active wave has enemies')
        for (const enemy of enemies) {
            f.time.now++
            const source = pet ? run.pets[0].guid : run.challenges[run.part_index].control
            ends = f.call('BattleInfoReduce', {
                base_time: String(f.time.now * 1000),
                uint64_dic: [source, enemy.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -enemy.hp } }],
            })
            assert.equal(f.state().combat.entities[enemy.uuid].hp, 0)
        }
    }
    assert.fail('current room did not settle after all actual groups died')
}
function amount(s, id) {
    if (id === 2) return s.player.basic_info.gold
    return Number(s.player.attr_infos.attrs.find((a) => a.attr_id === id)?.attr_val ?? 0)
}

test('current season enters both configured rooms and settles real deaths, one-time table rewards and ordinary formation restoration', () => {
    const f = fixture('abyss-current-season')
    try {
        const before = structuredClone(f.state()),
            packets = f.call('AbyssChallenge', f.request),
            run = f.state().abyssRun,
            expected = abyssRoute(f.tables, f.request.challenge_list[0].dungeon_id).route
        assert.equal(run.map_id, expected.map_id)
        assert.equal(run.dungeon_id, 35120)
        const entry = f.decode(packets, 'SCProtoAbyssLevelInfoUpdate')
        assert.equal(entry.mode, 3)
        assert.deepEqual(
            entry.level_info,
            f.decode(packets, 'SCProtoAbyssData').rotation_mode_info.find((x) => x.cur_level === f.level.id),
        )
        assert.equal(f.decode(packets, 'SCProtoAbyssDungeonInfoSync').dungeon_id, 35120)
        assert(f.decode(packets, 'CSProtoSceneModeChange').mode > 0)
        assert(
            packets.findIndex((p) => p.id === 11460) <
                packets.findIndex(
                    (p) => p.id === 9103 && f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).cmd === 256,
                ),
        )
        assert(run.heroes.every((h) => BigInt(h.guid) >> 56n === 30n))
        assert(run.pets.every((p) => BigInt(p.guid) >> 56n === 31n))
        const selected = f.tables.find('abbys_buff', f.request.challenge_list[0].buff_id)
        const fixed = f.tables.find('abbys_buff', f.tables.find('abbys_time', run.rotation_id).buff)
        assert.deepEqual(run.map_hero_element_ids, [fixed.buffid, selected.buffid])
        assert.deepEqual(f.decode(packets, 'SCProtoAbyssDungeonMonsterBuffSync').buff_ids, [fixed.monsterbuffid])
        assert.deepEqual(f.state().player.heros_info.heros, before.player.heros_info.heros)
        assert.deepEqual(f.state().pets, before.pets)
        start(f)
        const first = completeRoom(f, true)
        assert.equal(f.decode(first, 'CSProtoAbyssDungeonEndSync').last_dungeon, false)
        assert.equal(f.state().abyss.rotation.levels[f.level.id].passed, false)
        const secondRoom = f.call('AbyssChallengeNext')
        assert.equal(f.state().abyssRun.dungeon_id, 35130)
        assert.deepEqual(f.state().abyssRun.map_hero_element_ids, [
            fixed.buffid,
            f.tables.find('abbys_buff', f.request.challenge_list[1].buff_id).buffid,
        ])
        assert.deepEqual(f.decode(secondRoom, 'SCProtoAbyssDungeonMonsterBuffSync').buff_ids, [fixed.monsterbuffid])
        start(f)
        const last = completeRoom(f)
        assert.equal(f.decode(last, 'CSProtoAbyssDungeonEndSync').last_dungeon, true)
        const won = structuredClone(f.state())
        assert.equal(won.abyss.rotation.levels[f.level.id].passed, true)
        assert.equal(won.abyss.maxRotation3starCount, 1)
        assert.equal(won.abyss.rotation.bestWin.level, f.level.id)
        const delta = f.decode(last, 'SCProtoAbyssLevelInfoUpdate').level_info
        assert.equal(delta.passed, true)
        assert.equal(delta.star_num, won.abyss.rotation.levels[f.level.id].star_num)
        assert.deepEqual(
            delta.challenge_list.map((x) => x.win),
            [true, true],
        )
        const claimed = f.decode(f.call('AbyssGetPassReward', { mode: 3 }), 'CSProtoAbyssGetPassReward')
        assert.deepEqual(
            claimed.level_info.map((x) => x.cur_level),
            [f.level.id],
        )
        for (const reward of parseRewards(f.level.levelReward))
            assert.equal(amount(f.state(), reward.itemid) - amount(won, reward.itemid), reward.itemnum)
        const paid = structuredClone(f.state())
        assert.throws(
            () => f.call('AbyssGetPassReward', { mode: 3 }),
            (e) => e.code === ErrorCode.AbyssPassedRewardAlready,
        )
        assert.deepEqual(f.state(), paid)
        const quit = f.call('AbyssChallengeQuit')
        assert.deepEqual(f.decode(quit, 'SCProtoAbyssDungeonMonsterBuffSync').buff_ids, [])
        const reset = quit
            .filter((p) => p.id === 9103)
            .map((p) => f.protocol.decode(f.protocol.byId.get(9103).rsp, p.payload))
            .find((r) => r.cmd === 47)
        assert.ok(reset.map_info.map_ele.hero_ele.del.includes(fixed.buffid))
        assert.equal(f.state().abyssRun, undefined)
        assert.equal(f.state().world.map_id, before.world.map_id)
        assert.deepEqual(
            f.state().player.group_mgrs.find((g) => g.type === 1),
            before.player.group_mgrs.find((g) => g.type === 1),
        )
    } finally {
        f.store.close()
    }
})

test('current scene with generic counter three requires both real scene groups and nine monsters before winning', () => {
    const f = fixture('abyss-current-scene-counter', 101005)
    try {
        const plan = abyssBattlePlan(f.tables, 35200)
        assert.deepEqual(plan.object_ids, [5, 7])
        assert.equal(
            [...plan.slots.values()].reduce((n, slots) => n + slots.length, 0),
            9,
        )
        assert.equal(f.tables.find('dungeon', 35200).victoryCondition, '2500#99016#0#0#3')
        assert.equal(f.tables.find('dungeon_scene', 6849).victoryCondition, '2500#99016#0#0#2')
        f.call('AbyssChallenge', f.request)
        assert.equal(f.state().world.map_id, 6849)
        start(f)
        assert.equal(f.state().abyssRun.phase, 'running')
        const ended = completeRoom(f, true),
            run = f.state().abyssRun
        assert.equal(f.decode(ended, 'CSProtoAbyssDungeonEndSync').state, 3)
        assert.deepEqual(run.completed_objects, [5, 7])
        for (const id of plan.object_ids) {
            const record = f.state().worldObjects['6849:' + id]
            assert.equal(record.active, false)
            assert.deepEqual(record.expand_data.battle_group.world_indexes, [])
        }
        assert.equal(f.state().abyss.rotation.levels[f.level.id].passed, false, 'second half still required')
    } finally {
        f.store.close()
    }
})

test('cold login archives a retired abyss attempt atomically and restores its entrance without touching permanent assets or earned receipts', () => {
    const f = fixture('abyss-current-legacy-recovery')
    try {
        f.call('AbyssChallenge', f.request)
        assert.equal(
            recoverRetiredAbyssRun(f.tables, structuredClone(f.state()), f.time.now),
            false,
            'valid current entry is retained',
        )
        f.store.transact(f.session.id, 0, (s) => {
            // Deliberate old-save input, not a claimed gameplay result. Its
            // obsolete level/room identities are never used as live tables.
            const run = s.abyssRun
            Object.assign(run, {
                level_id: 30005,
                dungeon_id: 35050,
                map_id: 6834,
                rooms: [{ dungeon_id: 35050, map_id: 6834, point_id: 683401, object_ids: [5, 7] }],
            })
            s.world.map_id = 6834
            s.abyss.rotation.levels[30005] = { passed: true, star_num: 3, pass_level_reward_flag: true }
            // Isolate cold-login recovery from automatic main-story entry.
            // This test neither plays nor awards those task fixtures.
            s.tasks = []
            s.taskRecords = f.tables.get('task').map((row) => ({ task_id: row.id, count: 1 }))
            // Match ordinary cold-login defaults on newly granted heroes so
            // the full-record equality below isolates recovery's asset effect.
            for (const hero of s.player.heros_info.heros) {
                hero.daily_gift_num ??= 0
                hero.dorm_id ??= 0
            }
            new SystemUnlocks(f.tables).prepare(s)
        })
        const coldSession = {},
            old = structuredClone(f.state()),
            encode = f.protocol.encode.bind(f.protocol),
            loginType = f.protocol.byId.get(5001).rsp
        try {
            f.protocol.encode = (type, data) => {
                if (type === loginType) throw Error('abyss recovery codec')
                return encode(type, data)
            }
            assert.throws(() => f.call('EnterGame', { open_id: f.name }, coldSession), /abyss recovery codec/)
            assert.deepEqual(f.state(), old)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('EnterGame', { open_id: f.name }, coldSession),
            s = f.state()
        assert(packets.some((p) => p.id === 5001))
        assert.equal(s.abyssRun, undefined)
        assert.equal(s.world.map_id, old.abyssRun.return_world.map_id)
        assert.deepEqual(s.player.heros_info.heros, old.player.heros_info.heros)
        assert.deepEqual(s.pets, old.pets)
        assert.deepEqual(s.abyss.rotation.levels[30005], old.abyss.rotation.levels[30005])
        const records = Object.values(s.compatibilityDiagnostics.abyssSources)
        assert.equal(records.length, 1)
        assert.equal(records[0].reason, 'retired-level-entry')
        assert.deepEqual(records[0].run, old.abyssRun)
        assert.deepEqual(records[0].progress, old.abyss.rotation.levels[30005])
        assert(!s.player.group_mgrs.some((m) => m.type === 7))
    } finally {
        f.store.close()
    }
})
