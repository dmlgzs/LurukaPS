import test from 'node:test'
import assert from 'node:assert/strict'
import { sealArenaScoreOutcome } from '../src/npc-kibo-outcome-time.js'
import { parseRewards } from '../src/rewards.js'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('1003 victory projects only the four permanent formation pets after 6505 and preserves reserves on rollback', (t) => {
    const f = npcArenaFixture('npc-duel-xp-sync', 1003, { layoutVersion: 5 })
    t.after(() => f.close())
    f.prepare()
    f.call('GMCommands', { cmds: [{ command: Buffer.from('give 5 500001 1').toString('base64') }] })
    // Official 20261212003155, 8280. Only the pre-match levels and
    // experience are needed. Two participants are at the level cap.
    f.store.transact(f.session.id, 0, (s) => {
        const levels = [
            [9, 36],
            [30, 560],
            [30, 560],
            [5, 0],
        ]
        const group = s.kiboDuelGroups[0].pet_guids.filter((p) => !p.is_trial)
        for (const [index, member] of group.entries()) {
            const pet = s.pets.find((p) => p.guid === member.id)
            ;[pet.lv, pet.exp] = levels[index]
        }
    })
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.ready()
    f.advance(98000)
    f.store.transact(f.session.id, 0, (s) => {
        const run = s.combat.npcDuel
        run.scores[2] = 0
        s.combat.npcDuel = sealArenaScoreOutcome(run, f.nowMs, run.scores, 'death')
    })
    const before = structuredClone(f.state()),
        saved = f.sql()
    const formation = before.combat.npcDuel.formation_snapshot.pet_guids
    const ids = formation.filter((x) => !x.is_trial).map((x) => x.guid)
    assert.equal(ids.length, 4)
    const reserve = before.pets.find((p) => !ids.includes(p.guid))
    assert.ok(reserve)
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(6517).rsp) throw Error('duel-profile-rollback')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.tick(), /duel-profile-rollback/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), saved)
    } finally {
        f.protocol.encode = encode
    }
    const frames = f.tick()
    const xp = f.decode(frames, 'CSProtoLvUpPetSync').flatMap((d) => d.infos)
    const pets = f.decode(frames, 'CSProtoPetInfoSync').flatMap((d) => d.pet_infos.pets)
    assert.deepEqual(
        frames.map((p) => p.id).filter((id) => [11806, 6602, 6505, 6601, 6517, 10740, 5008].includes(id)),
        [11806, 6602, 6505, 6601, 6517, 10740, 5008],
    )
    const notices = f.decode(frames, 'CSProtoActiveTaskComplete').flatMap((r) => r.task_infos)
    assert.deepEqual(
        notices.map((row) => [row.task_id, row.task_value, row.task_status]),
        [[5, 1, 1]],
    )
    const day = f.decode(frames, 'CSProtoDailyActiveInfoSync')[0].group_infos.find((g) => g.task_type === 1)
    assert.deepEqual(
        day.task_infos.find((row) => row.task_id === 5),
        notices[0],
    )
    assert.equal(day.active_value, 0)
    const [progress] = f.decode(frames, 'CSProtoKiboDuelGroupInfoSync')
    assert.equal(progress.use_slot, 0)
    assert.deepEqual(
        progress.area_infos.map((r) => [r.id, r.exp, r.lvl]),
        [[1, 30, 1]],
    )
    const [delta] = f.decode(frames, 'CSProtoSyncPlayerData')
    assert.deepEqual(delta.sbag_infos.items.map((item) => item.itemid).sort(), [402000, 1720001].sort())
    assert.equal(delta.heros_info, undefined)
    assert.ok(delta.attr_infos.attrs.some((row) => row.attr_id === 501 && row.attr_val === '30'))
    assert.deepEqual(
        xp.map((r) => [r.old_lv, r.old_exp, r.now_lv, r.now_exp]),
        [
            [9, 36, 14, 111],
            [30, 560, 30, 1260],
            [30, 560, 30, 1260],
            [5, 0, 13, 80],
        ],
    )
    assert.deepEqual(
        xp.map((row) => row.pet_guid),
        ids,
    )
    assert.deepEqual(pets.map((row) => row.guid).sort(), [...ids].sort())
    const state = f.state()
    for (const pet of pets) {
        const info = xp.find((row) => row.pet_guid === pet.guid)
        assert.deepEqual([pet.lv, pet.exp], [info.now_lv, info.now_exp])
        assert.equal(pet.type, 0)
        assert.equal(pet.rank, 0)
        assert.ok(pet.talent_grade > 0)
        assert.equal(pet.kibo_comprehension.length, 6)
        assert.equal(state.pets.find((p) => p.guid === pet.guid).type, 1)
    }
    assert.deepEqual(
        state.pets.find((p) => p.guid === reserve.guid),
        reserve,
    )
    assert.equal(
        f.tick().some((p) => [6505, 6517, 6602].includes(p.id)),
        false,
    )
    f.call('GetActiveReward', { u32s: [5] })
    assert.equal(f.state().dailyActive.day.active, 20)
    f.call('GetActiveValueReward', { u32: 1 })
    assert.deepEqual(f.state().dailyActive.day.rewardIds, [1])
    f.call('GetActiveReward', { u32s: [5] })
    assert.equal(f.state().dailyActive.day.active, 20)
})
function enter(f) {
    f.prepare()
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    f.ready()
}

function finishAt(f, elapsedMs) {
    f.advance(elapsedMs)
    f.store.transact(f.session.id, 0, (state) => {
        const run = state.combat.npcDuel
        run.scores[2] = 0
        state.combat.npcDuel = sealArenaScoreOutcome(run, f.nowMs, run.scores, 'death')
    })
    const packets = f.tick()
    return {
        packets,
        result: f.decode(packets, 'SCProtoKiboDuelArenaResultInfoSync')[0],
        record: f.state().kiboDuelRecords[f.duel.id],
    }
}

test('timed NPC victory publishes seven-day wins and area level once across timer rollback and EXIT', () => {
    const f = npcArenaFixture('duel-nday-current', 1003, { layoutVersion: 5 })
    const now = f.game.clock(),
        encode = f.protocol.encode
    const targets = (snapshot) =>
        snapshot.target_infos.filter((t) => [10204, 10604].includes(t.id)).map((t) => [t.id, t.progress, t.state])
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 35
            s.tasks = []
            s.taskRecords = [106010, 106013, 106015, 108016, 106019, 206047].map((task_id) => ({
                task_id,
                count: 1,
                time: 1,
            }))
            f.game.systemUnlocks.prepare(s)
            s.activities[70001] = { opened: now - 5 * 86400, claims: [], sign: { count: 0, time: 0, reward_count: 0 } }
            s.noviceDuelVictory = { version: 1, revision: 2, counts: { '1:1': 2 } }
            s.kiboDuelAreas = { 1: { id: 1, lvl: 2, exp: 145, got_lvl_reward: [1] } }
            assert.deepEqual(targets(f.game.activities.nday(s, now)), [
                [10204, 2, 0],
                [10604, 2, 0],
            ])
        })
        enter(f)
        f.advance(90000)
        f.store.transact(f.session.id, 0, (s) => {
            const run = s.combat.npcDuel
            run.scores[2] = 0
            s.combat.npcDuel = sealArenaScoreOutcome(run, f.nowMs, run.scores, 'death')
        })
        const before = structuredClone(f.state()),
            saved = f.sql()
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(10772).rsp) throw Error('arena-nday-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.game.tick(f.session.id, f.session), /arena-nday-codec/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), before)
        assert.deepEqual(f.sql(), saved)
        const result = f.tick()
        const [progress] = f.decode(result, 'SCProtoNDayInfoSync')
        assert.equal(result.filter((p) => p.id === 10772).length, 1)
        assert.deepEqual(targets(progress), [
            [10204, 3, 1],
            [10604, 3, 1],
        ])
        assert.equal(f.state().noviceDuelVictory.revision, 3)
        assert.equal(f.state().kiboDuelAreas[1].lvl, 3)
        assert(f.state().activities[70001].nday_finished.includes(10204))
        f.advance(Math.ceil(f.state().combat.npcDuel.exit_at * 1000) - f.nowMs)
        const exit = f.tick()
        assert(exit.some((p) => p.id === 11806))
        assert(!exit.some((p) => p.id === 10772))
        assert.equal(f.state().noviceDuelVictory.revision, 3)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})
test('10740 keeps the fastest 1003 victory while 11806 reports the current elapsed time', () => {
    const f = npcArenaFixture('duel-best-time-current', 1003)
    try {
        enter(f)
        const first = finishAt(f, 98000)
        assert.equal(first.record.success_time, '98')
        assert(first.result.is_first)
        // Consecutive official wins in 20261212003155, 012249 and 013433.
        for (const [seconds, best] of [
            [111, 98],
            [90, 90],
        ]) {
            f.advance(Math.ceil(f.state().combat.npcDuel.exit_at * 1000) - f.nowMs)
            f.tick()
            f.call('MultiCampaignRestart')
            f.ready()
            const attempt = finishAt(f, seconds * 1000)
            assert.equal(attempt.result.clearance_time, String(seconds))
            assert.equal(attempt.result.is_first, false)
            assert.equal(attempt.record.success_time, String(best))
            const packets = f.decode(attempt.packets, 'CSProtoKiboDuelGroupInfoSync')
            assert.deepEqual(packets[0].area_infos, [])
            assert.ok(
                attempt.packets.findIndex((p) => p.id === 11806) < attempt.packets.findIndex((p) => p.id === 10740),
            )
            assert.ok(!attempt.packets.some((p) => [6505, 6517].includes(p.id)))
            assert.equal(packets.flatMap((p) => p.records).find((r) => r.id === 1003).success_time, String(best))
            assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, [])
        }
    } finally {
        f.close()
    }
})

test('new10740 success_time uses proven elapsed seconds and preserves an existing legacy completion receipt', () => {
    const f = npcArenaFixture('duel-success-time-current', 1003)
    try {
        enter(f)
        const first = finishAt(f, 80134)
        assert.equal(first.result.clearance_time, '80')
        assert.equal(first.record.success_time, '80', 'official10740 uses80, not an epoch timestamp')
        const wire = f
            .decode(first.packets, 'CSProtoKiboDuelGroupInfoSync')
            .flatMap((packet) => packet.records ?? [])
            .find((record) => record.id === f.duel.id)
        assert.equal(wire.success_time, '80')

        f.advance(Math.ceil(f.state().combat.npcDuel.exit_at * 1000) - f.nowMs)
        f.tick()
        f.call('MultiCampaignRestart')
        f.ready()
        const legacy = { id: f.duel.id, star: first.record.star, success_time: '1790000000' }
        f.store.transact(f.session.id, 0, (state) => {
            state.kiboDuelRecords[f.duel.id] = structuredClone(legacy)
        })
        const repeated = finishAt(f, 12000)
        assert.equal(repeated.result.clearance_time, '12')
        assert.equal(repeated.result.is_first, false)
        assert.deepEqual(repeated.record, legacy, 'do not invent a historical duration or reopen old claims')
        const sync = (frames) =>
            f
                .decode(frames, 'CSProtoKiboDuelGroupInfoSync')
                .flatMap((p) => p.records)
                .find((r) => r.id === f.duel.id)
        assert.equal(sync(repeated.packets).success_time, '12')
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt.rewards, parseRewards(f.duel.commonReward))
        assert.equal(sync(f.coldLogin()).success_time, '12')
    } finally {
        f.close()
    }
})

test('subsecond proven success keeps the nonzero completion sentinel without changing displayed elapsed time', () => {
    const f = npcArenaFixture('duel-subsecond-success-current', 1003)
    try {
        enter(f)
        const finished = finishAt(f, 134)
        assert.equal(finished.result.clearance_time, '0')
        assert.equal(finished.record.success_time, '1', 'current native/Lua interpret zero as not completed')
        assert.equal(finished.result.is_first, true)
        const record = structuredClone(finished.record),
            receipt = structuredClone(f.state().combat.npcDuel.reward_receipt)
        f.tick()
        assert.deepEqual(f.state().kiboDuelRecords[f.duel.id], record)
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt, receipt)
    } finally {
        f.close()
    }
})
