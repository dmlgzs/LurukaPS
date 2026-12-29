import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import {
    recordCrisisTrigger,
    surpriseCatalogue,
    captureCrisisOpenings,
    withCrisisOpenings,
    crisisHistoryRow,
    requireCrisisOpening,
} from '../src/crisis-surprise.js'
import { getEntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { grantRewards } from '../src/rewards.js'
import {
    recordCrisisVictory,
    requireCrisisPolicy,
    crisisDefinition,
    crisisChallengeRewards,
} from '../src/crisis-dungeons.js'

function qualify(f) {
    f.store.transact(f.session.id, 0, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        s.player.basic_info.lv = 34
        s.taskRecords.push({ task_id: 106013, count: 1, time: 1799999900 })
        s.entrust = {
            records: {
                5: {
                    entrust_id: 5,
                    entrust_star: 1,
                    success_time: '1799999900',
                    group_id: 1,
                    difficulty_id: 0,
                    entrust_start_bit: 1,
                    first_reward_claimed: true,
                },
            },
            starRewards: {},
            nextInstanceId: 1,
        }
    })
}

test('imported surprise retains only the remaining time and does not confuse a score with a clear', () => {
    const f = npcArenaFixture('crisis-import-window')
    try {
        const at = 1800000000,
            now = at + 60
        const saved = captureCrisisOpenings(
            f.tables,
            [
                { dungeon_id: 3024, enable_end_time: at + 28800, star: 1, score: 649, status: 0 },
                { dungeon_id: 3204, enable_end_time: at - 20, star: 1, score: 649, status: 0 },
                { dungeon_id: 3022, enable_end_time: at + 28801, status: 0 },
                { dungeon_id: 3001, enable_end_time: at + 500, status: 0 },
            ],
            at,
            now,
        )
        assert.deepEqual(saved.open, { 3024: at + 28800 })
        const state = { crisisSurprise: saved }
        const config = { dungeon: f.tables.find('dungeon', 3024) }
        assert.equal(requireCrisisOpening({ state, now }, config), at + 28800)
        assert.throws(() => requireCrisisOpening({ state, now: at + 28800 }, config), {
            code: ErrorCode.InstanceIdOutTime,
        })
        const row = withCrisisOpenings(f.tables, state, [], now).find((r) => r.dungeon_id === 3024)
        assert.deepEqual([row.status, row.star, row.score, row.enable_end_time], [0, 1, 649, at + 28800])
        assert.deepEqual(crisisHistoryRow(state, 3024, 30401, 639, null, at - 10), row)
        assert.equal(state.crisisDungeons, undefined)
        assert.equal(requireCrisisPolicy().importedStatusZeroStars, 'display-only')
        const local = { ...structuredClone(f.state()), crisisSurprise: saved }
        const run = {
            kind: 'crisis',
            instance_id: 1,
            entrust_id: 30401,
            dungeon_id: 3024,
            map_id: 639,
            battle_start_time: now,
            battle_complete: true,
            end_time: now + 10,
            clearance_time_ms: 10000,
        }
        const balance = () => BigInt(local.player.attr_infos.attrs.find((a) => a.attr_id === 413)?.attr_val ?? 0)
        const before = balance(),
            reward = crisisChallengeRewards(f.tables, crisisDefinition(f.tables, 30401), 1)[0]
        assert.equal(recordCrisisVictory(f.tables, local, run, 1, now + 10, true), true)
        assert.deepEqual(
            local.crisisDungeons.victories[1].over_stars.map((r) => r.star),
            [1],
        )
        assert.equal(recordCrisisVictory(f.tables, local, run, 1, now + 10, true), false)
        assert.equal(recordCrisisVictory(f.tables, local, { ...run, instance_id: 2 }, 1, now + 20, true), true)
        assert.deepEqual(local.crisisDungeons.victories[2].over_stars, [])
        assert.equal(balance(), before + BigInt(reward.rewards[0].itemnum))
    } finally {
        f.close()
    }
})

test('9512 keeps expired crisis deadlines on cold login without notices or renewed admission', (t) => {
    const f = npcArenaFixture('crisis-expired-history', 1003, { layoutVersion: 5 })
    t.after(() => f.close())
    const now = Math.floor(f.nowMs / 1000),
        end = now - 1
    f.store.transact(f.session.id, 0, (s) => {
        s.crisisSurprise = {
            version: 1,
            counts: {},
            open: { 3024: end },
            history: { 3203: { star: 1, score: 649, end: now - 2 } },
        }
    })
    const packets = f.coldLogin()
    const rows = f.decode(packets, 'CSProtoMultiCampaignInfoSync').flatMap((r) => r.camp)
    const expired = rows.filter((r) => r.dungeon_id === 3024)
    assert.equal(expired.length, 1)
    assert.equal(expired[0].enable_end_time, end)
    assert.equal(expired[0].status, 0)
    assert.equal(rows.find((r) => r.dungeon_id === 3203).enable_end_time, now - 2)
    assert(!packets.some((p) => p.id === 9555))
    assert.throws(() => requireCrisisOpening({ state: f.state(), now }, { dungeon: f.tables.find('dungeon', 3024) }), {
        code: ErrorCode.InstanceIdOutTime,
    })
    const prior = { dungeon_id: 3024, status: 4, star: 7, stage_id: 30401, dungeon_scene_id: 639, score: 0 }
    assert.deepEqual(
        withCrisisOpenings(f.tables, f.state(), [{ ...prior }], now).filter((r) => r.dungeon_id === 3024),
        [{ ...prior, enable_end_time: end }],
    )
})

test('NPC settlement publishes 9555 and 9512 once, admitting the timed solo crisis after reconnect', () => {
    const f = npcArenaFixture('crisis-surprise-current', 1003, { layoutVersion: 5 })
    const enter = () => f.call('MultiCampaignCreate', { scene_type: 12, dungeon_id: 3024 })
    const read = (frames, id) =>
        frames.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const open = (frames) =>
        read(frames, 9512)
            .flatMap((p) => p.camp)
            .find((r) => r.dungeon_id === 3024)
    try {
        qualify(f)
        assert.throws(enter, { code: ErrorCode.ChapterNotOpen })
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.advance(1000)
        f.tick()
        f.store.transact(f.session.id, 0, (s) => {
            // One previous NPC participation. Use the actual timed settlement
            // of the current arena, without playing the intervening turns.
            s.crisisSurprise = { version: 1, counts: { 4004: 1 }, open: {} }
            s.combat.npcDuel.scores = { 1: 875, 2: 1000 }
        })
        f.advance(Math.ceil(f.state().combat.npcDuel.end_at * 1000) - f.nowMs)
        const original = f.game.rng
        f.game.rng = (min, max) => (max === 10000 ? 999 : max === 2 ? 1 : original(min, max))
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === this.byId.get(9512).rsp) throw Error('deadline rollback')
                return encode.call(this, name, ...args)
            }
            assert.throws(() => f.tick(), /deadline rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state().crisisSurprise, { version: 1, counts: { 4004: 1 }, open: {} })
        const packets = f.tick()
        const end = Math.floor(f.nowMs / 1000) + 28800
        assert.deepEqual(read(packets, 9555), [{ dungeon_id: 3024, enable_end_time: end }])
        assert.equal(open(packets).enable_end_time, end)
        assert(packets.findIndex((p) => p.id === 9555) < packets.findIndex((p) => p.id === 9512))
        assert(!f.tick().some((p) => p.id === 9555))
        f.call('MultiCampaignQuit')
        const restored = f.coldLogin()
        assert.equal(open(restored).enable_end_time, end)
        assert.equal(read(restored, 9555).length, 0)
        f.game.rng = original
        f.advance((end - 1) * 1000 - f.nowMs)
        assert.equal(open(enter()).enable_end_time, end)
        assert.equal(f.state().entrust.run.entrust_id, 30401)
        assert.equal(f.state().world.map_id, 639)
        f.call('MultiCampaignPlayerLoadFinish')
        const route = getEntrustCatalog(f.tables).get(30401, 'crisis')
        const plan = crisisBlueprintPlan(f.tables, route.scene, route.crisis)
        f.store.transact(f.session.id, 0, (s) => {
            // Jump to the final encounter, retaining the real admission and claim paths.
            const run = s.entrust.run
            run.stage_index = plan.story.boss_index
            run.battle_start_time = end - 1
            run.materialStory = { phase: 'done', mid_run: true, story_id: plan.story.story_id }
            s.combat.entities = {}
            ensureEntrustSceneObjects(f.tables, s, end - 1)
            grantRewards(f.tables, s, [{ itemtype: 10, itemid: 412, itemnum: 1 }])
        })
        f.advance(2000)
        const hero = f.state().player.heros_info.heros.find((h) => h.type === 1 && !h.trail)
        const targets = Object.values(f.state().combat.entities).filter((x) => x.object_id === plan.story.boss_id)
        assert(targets.length)
        const battle_info = targets.flatMap((x, i) =>
            (x.hp_phases ?? [x.hp]).map((hp) => ({
                hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -hp },
            })),
        )
        const victory = f.call('BattleInfoReduce', {
            base_time: String(f.nowMs),
            uint64_dic: [hero.guid, ...targets.map((x) => x.uuid)],
            battle_info,
        })
        assert(f.state().entrust.run.battle_complete)
        const completed = read(victory, 6602)
            .flatMap((r) => r.task_infos)
            .filter((r) => r.task_id === 8)
        assert.equal(completed.length, 1)
        assert.equal(completed[0].task_status, 1)
        const tasks = read(victory, 6601)
            .flatMap((r) => r.group_infos)
            .flatMap((g) => g.task_infos)
        assert.equal(tasks.find((r) => r.task_id === 1008).task_value, 1)
        assert(victory.findIndex((p) => p.id === 6602) < victory.findIndex((p) => p.id === 9513))
        const fee = () => BigInt(f.state().player.attr_infos.attrs.find((row) => row.attr_id === 412)?.attr_val ?? 0)
        const before = fee()
        const claim = () => f.call('StaminaBoxGet', { box_id: route.chest.id, times: 1 })
        const paid = claim()
        assert(!read(paid, 6602).some((r) => r.task_infos.some((row) => row.task_id === 8)))
        assert.deepEqual(
            paid.map((p) => p.id).filter((id) => [9609, 9606, 9974, 9002, 9513, 9103].includes(id)),
            [9609, 9606, 9974, 9002, 9103],
        )
        assert.deepEqual(read(paid, 9609), [{ reward_claimed_num: 1 }])
        assert.deepEqual(read(paid, 9606), [{ player_id: f.session.id }])
        assert.equal(fee(), before - 1n)
        assert(!claim().some((p) => p.id === 9609 || p.id === 9606))
        assert.equal(fee(), before - 1n)
        f.call('MultiCampaignQuit')
        assert.throws(enter, { code: ErrorCode.InstanceIdOutTime })
    } finally {
        f.close()
    }
})

test('surprise table keeps six tiers, counts qualifying actions only and never renews an active dungeon', () => {
    const f = npcArenaFixture('crisis-surprise-table')
    try {
        const model = surpriseCatalogue(f.tables)
        assert.equal(model.candidates.size, 12)
        assert.equal([...model.byKind.values()].flat().length, 42)
        const events = []
        const c = {
            tables: f.tables,
            state: structuredClone(f.state()),
            now: 1800000000,
            randomInt: () => 0,
            pushBefore: (name, value) => events.push([name, value]),
        }
        recordCrisisTrigger(c, 11006, 30)
        assert.equal(c.state.crisisSurprise, undefined)
        qualify(f)
        c.state = structuredClone(f.state())
        recordCrisisTrigger(c, 11006, 29)
        assert.equal(c.state.crisisSurprise.counts[4001], 29)
        c.randomInt = () => 1000
        recordCrisisTrigger(c, 11006, 1)
        assert.equal(events.length, 0)
        c.randomInt = () => 0
        recordCrisisTrigger(c, 11006, 61)
        assert.equal(c.state.crisisSurprise.counts[4001], 1)
        assert.deepEqual(c.state.crisisSurprise.open, { 3204: c.now + 28800, 3024: c.now + 28800 })
        const prior = structuredClone(c.state.crisisSurprise)
        c.now += 60
        recordCrisisTrigger(c, 11006, 30)
        assert.deepEqual(c.state.crisisSurprise, prior)
        assert.equal(events.filter((x) => x[0] === 'SCProtoOpenMultiCompaignNtf').length, 2)
        // A fresh qualifying login day uses the full 9512. Re-entering on
        // that day cannot roll the other candidate or emit a second notice.
        const rng = f.game.rng
        f.game.rng = (min, max) => (max === 10000 || max === 2 ? 0 : rng(min, max))
        f.advance(86400000)
        const first = f.coldLogin()
        const load = (packets) =>
            f
                .decode(packets, 'CSProtoMultiCampaignInfoSync')
                .flatMap((x) => x.camp)
                .filter((r) => r.enable_end_time)
        assert.deepEqual(
            load(first).map((r) => r.dungeon_id),
            [3204],
        )
        assert.equal(first.filter((p) => p.id === 9555).length, 1)
        const again = f.coldLogin()
        assert.deepEqual(load(again), load(first))
        assert(!again.some((p) => p.id === 9555))
    } finally {
        f.close()
    }
})
