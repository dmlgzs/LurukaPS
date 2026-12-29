import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { getEntrustCatalog } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { materialStoryPlan } from '../src/multiple-material-story.js'
import { crisisRevision, crisisClearCount, crisisDefinition, crisisChallengeRewards } from '../src/crisis-dungeons.js'
import { crisisClearRule, crisisClearValue } from '../src/crisis-clear-progress.js'
import { journeyModel } from '../src/journey.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'

test('crisis layout compiles once across combat, victory, story and chest lookups within one table snapshot', () => {
    const tables = new Tables(configuration().tables)
    const catalog = getEntrustCatalog(tables)
    const { scene, crisis, dungeon } = catalog.get(10101, 'crisis')
    const map = 'worldmap_' + scene.id
    let reads = 0
    const get = tables.get.bind(tables)
    tables.get = (name) => {
        if (name === map) reads++
        return get(name)
    }
    const plan = crisisBlueprintPlan(tables, scene, crisis)
    assert.equal(catalog.stages(crisis.id, 'crisis'), plan.stages)
    assert.equal(catalog.victoryObjects(crisis.id, 'crisis'), plan.victoryObjects)
    assert.equal(catalog.chest(crisis.id, 'crisis').worldmapid, plan.stages.at(-1).row.id)
    assert.equal(
        materialStoryPlan(tables, { kind: 'crisis', map_id: scene.id, entrust_id: crisis.id, dungeon_id: dungeon.id }),
        plan.story,
    )
    assert.equal(reads, 1)
    const other = Object.create(tables)
    other.get = (name) => (name === map ? [] : get(name))
    assert.throws(() => crisisBlueprintPlan(other, scene, crisis), { code: ErrorCode.GameConfig })
    other.get = get
    assert.notEqual(crisisBlueprintPlan(other, scene, crisis), plan)
    assert.throws(() => crisisBlueprintPlan(tables, scene, { ...crisis, dungeonId: 0 }), { code: ErrorCode.GameConfig })
    assert.throws(() => crisisBlueprintPlan(tables, { ...scene, mapId: 0 }, crisis), { code: ErrorCode.GameConfig })
})

test('crisis star settlement shares one drop index and checks only newly earned rows on repeat', () => {
    const tables = new Tables(configuration().tables)
    const config = crisisDefinition(tables, 30201)
    let reads = 0
    const rows = tables.get('drop').map((row) => ({
        ...row,
        get dropId() {
            reads++
            return row.dropId
        },
    }))
    const source = {
        get(name) {
            assert.equal(name, 'drop')
            return rows
        },
    }
    const reward = (mask) =>
        crisisChallengeRewards(source, config, mask).map((row) => [row.star, row.rewards[0].itemnum])
    assert.deepEqual(reward(7), [
        [1, 12],
        [2, 20],
        [3, 24],
    ])
    assert.equal(reads, rows.length + 3)
    reads = 0
    assert.deepEqual(reward(6), [
        [2, 20],
        [3, 24],
    ])
    assert.equal(reads, 2)
    rows.push(rows.find((row) => row.dropId === config.challenges[1]))
    assert.throws(() => reward(2), { code: ErrorCode.FunctionClosed })
})

test('current solo crisis9510 follows serial waves and mid-run story, settles once and atomically claims a paid multi-share chest', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crisis-solo-current-')),
        file = path.join(dir, 'runtime.sqlite'),
        cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        name = 'crisis-solo-current',
        previousRewardLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(dir, 'reward-source-warnings.jsonl')
    let store = new Store(file),
        nowMs = 1800000000000,
        seq = 1,
        session = {},
        game = new Game(protocol, store, tables, { clock: () => Math.floor(nowMs / 1000), rng: () => 0 })
    const call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            assert(entry, 'current protocol ' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        run = () => state().entrust?.run,
        balance = (id) => BigInt(state().player.attr_infos.attrs.find((r) => r.attr_id === id)?.attr_val ?? 0),
        sql = () => savedRow(store, session.id),
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        interact = (id) => {
            const row = tables.find('worldmap_' + run().map_id, id),
                xyz = row.position.split('|').map(Number)
            // A location checkpoint avoids replaying an unrelated map walk.
            store.transact(session.id, Math.floor(nowMs / 1000), (s) => {
                s.world.pos = { x: Math.round(xyz[0] * 100), y: Math.round(xyz[1] * 100), z: Math.round(xyz[2] * 100) }
            })
            return call('WorldObjInteract', {
                objs: [{ obj: { obj_id: id, complete: true, state_data: { step: 0 } }, interact_type: 2 }],
            })
        },
        hurt = (objectId) => {
            const s = state(),
                hero = s.player.heros_info.heros.find((h) => h.type === 1 && !h.trail),
                enemies = Object.values(s.combat.entities).filter((e) => e.object_id === objectId && e.hp > 0)
            assert(hero && enemies.length)
            nowMs += 10
            return call('BattleInfoReduce', {
                base_time: String(nowMs),
                uint64_dic: [hero.guid, ...enemies.map((e) => e.uuid)],
                // Each hit stops at its current HP bar; send all bars of this
                // fresh wave to reach the actual settlement/rollback checks.
                battle_info: enemies.flatMap((e, i) =>
                    (e.hp_phases ?? [e.hp]).map((hp) => ({
                        hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -hp },
                    })),
                ),
            })
        }
    try {
        call('EnterGame', { open_id: name })
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            s.player.basic_info.lv = 20
            grantRewards(tables, s, [{ itemtype: 10, itemid: 411, itemnum: 10 }])
        })
        const origin = structuredClone(state().world),
            catalog = getEntrustCatalog(tables),
            route = catalog.get(10101, 'crisis'),
            plan = crisisBlueprintPlan(tables, route.scene, route.crisis),
            fee = balance(411),
            stamina = balance(3),
            stars = balance(413)
        const countGoals = [1320205, 5040201, 5040202],
            model = journeyModel(tables)
        assert(countGoals.every((id) => model.byTarget.get(id).supported))
        assert(
            [5040204, 5040205, 5040206].every((id) => model.byTarget.get(id).supported),
            'nonzero difficulty selection uses the separately approved minimum-difficulty contract',
        )
        assert(crisisClearRule(tables, [12253, 0, 1, 2]))
        assert(!crisisClearRule(tables, [12253, 0, 2, 2]))
        assert.equal(
            crisisClearValue(tables, { entrust: { records: { 10101: { entrust_star: 3 } } } }, [12253, 0, 1, 2]),
            0,
            'ordinary commission stars are not crisis victory history',
        )
        assert.equal(plan.stages.length, 7)
        assert.deepEqual(
            plan.stages.map((s) => s.type),
            [13, 50, 13, 50, 13, 50, 33],
        )
        call('MultiCampaignCreate', { dungeon_id: 3000, scene_type: 12 })
        assert.equal(run().kind, 'crisis')
        assert.equal(balance(411), fee, 'entry does not charge the chest currency')
        assert.equal(run().map_id, 620)
        call('MultiCampaignPlayerLoadFinish')
        assert.equal(run().battle_start_time, undefined)
        interact(plan.stages[0].row.id)
        const began = run().battle_start_time
        nowMs += 10000
        hurt(plan.stages[1].row.id)
        assert.equal(run().stage_index, 3)
        interact(plan.stages[2].row.id)
        assert.equal(run().battle_start_time, began, 'intermediate marker retains timer origin')
        nowMs += 10000
        hurt(plan.stages[3].row.id)
        const storyPackets = interact(plan.story.marker_id)
        assert(storyPackets.some((p) => p.id === 11270))
        assert.equal(run().materialStory.phase, 'playing')
        assert.equal(run().battle_start_time, began)
        const hp = Object.values(state().combat.entities)
            .filter((e) => e.object_id === plan.story.boss_id)
            .map((e) => e.hp)
        hurt(plan.story.boss_id)
        assert.deepEqual(
            Object.values(state().combat.entities)
                .filter((e) => e.object_id === plan.story.boss_id)
                .map((e) => e.hp),
            hp,
            'preloaded boss is not damageable before story END',
        )
        const vote = call('WorldVotingStartReq', { type: 1, params: [String(plan.story.story_id)] })
        assert(vote.some((p) => p.id === protocol.byName.get('SCProtoPlayerStoryStop').id))
        assert.equal(run().materialStory.phase, 'playing', 'skip vote still requires the real story END callback')
        nowMs += 5000
        call('PlayerStoryStop', { story_id: plan.story.story_id, op: 1 })
        assert.equal(run().materialStory.phase, 'done')
        assert.equal(run().battle_start_time, began)
        store.transact(session.id, Math.floor(nowMs / 1000), () => {}, { defer: true, fork: (base) => ({ ...base }) })
        const pending = store.pending.get(session.id),
            borrowed = structuredClone(pending.state),
            before = state(),
            saved = sql(),
            encode = protocol.encode
        protocol.encode = function (type, data) {
            if (type === protocol.byId.get(9518).rsp) throw Error('crisis-star-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => hurt(plan.story.boss_id), /crisis-star-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.strictEqual(store.pending.get(session.id), pending)
        assert.deepEqual(pending.state, borrowed, 'failed settlement does not mutate borrowed pending receipts')
        const victory = hurt(plan.story.boss_id)
        const firstHistory = decode(victory.find((p) => p.id === 9512)).camp[0]
        assert.deepEqual(decode(victory.find((p) => p.id === 9004)).u32s, [firstHistory.dungeon_id])
        assert(
            decode(victory.find((p) => p.id === 9001)).infos.some(
                (i) => i.ins_id === firstHistory.dungeon_id && i.auto_afk_unlocked,
            ),
        )
        assert.equal(firstHistory.end_time, String(run().battle_end_ms))
        assert(run().battle_complete)
        assert(crisisRevision(state()) > 0)
        assert.equal(crisisClearCount(state()), 1)
        assert.equal(state().journey.targets[1320205].value, 1)
        assert.equal(balance(413), stars + 23n, 'three first-star rewards are separate from paid drops')
        assert(victory.findIndex((p) => p.id === 9518) >= 0)
        assert.deepEqual(
            decode(victory.find((p) => p.id === 9518)).data.map((r) => r.rewards.src),
            [107, 107, 107],
        )
        assert.equal(JSON.parse(sql().state).entrust.run.battle_complete, true, 'fresh victory is durably saved')
        const chest = catalog.chest(10101, 'crisis'),
            completed = state(),
            paidSql = sql(),
            sequenceBefore = store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all()
        assert.throws(() => call('StaminaBoxGet', { box_id: chest.id, times: 4 }), {
            code: ErrorCode.StaminaBoxTimesInvalid,
        })
        assert.deepEqual(state(), completed)
        protocol.encode = function (type, data) {
            if (type === protocol.byName.get('CSProtoStaminaBoxGet').rsp) throw Error('crisis-chest-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => call('StaminaBoxGet', { box_id: chest.id, times: 2 }), /crisis-chest-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), completed)
        assert.deepEqual(sql(), paidSql)
        assert.deepEqual(store.db.prepare('SELECT name,value FROM sequences ORDER BY name').all(), sequenceBefore)
        const paid = call('StaminaBoxGet', { box_id: chest.id, times: 2 }),
            result = decode(paid.find((p) => p.id === protocol.byName.get('CSProtoStaminaBoxGet').id))
        const assertClosed = (frames, claimed) => {
            assert.deepEqual(
                frames
                    .map((p) => p.id)
                    .filter((id) => [9002, 9103, 9512, 9513, 9518, 9606, 9609, 9974, 9979].includes(id)),
                claimed ? [9609, 9606, 9974, 9002, 9103] : [9979, 9002, 9103],
            )
            const box = decode(frames.find((p) => p.id === 9002)).boxes[0]
            assert.equal(box.finish_time, 0)
            assert.equal(box.box_count, claimed ? 1 : 0)
            const update = decode(frames.find((p) => p.id === 9103))
            assert.equal(update.cmd, 47)
            assert.deepEqual(
                update.map_info.objs.map((o) => [o.obj_id, o.active, o.complete]),
                [[chest.worldmapid, claimed, true]],
            )
            assert.equal(run().scene_objects.find((o) => o.obj_id === chest.worldmapid).active, claimed)
        }
        assertClosed(paid, true)
        assert(result.reward.rewards.length > 0)
        assert.equal(balance(411), fee - 2n)
        assert.equal(balance(413), stars + 23n + 40n, 'paid base413 doubles while first-star23 does not')
        assert.equal(balance(3), stamina, '411 is not original stamina and awards no stamina XP')
        assert.equal(run().claim_times, 2)
        const afterPaid = state()
        const repeated = call('StaminaBoxGet', { box_id: chest.id, times: 2 })
        assert(!repeated.some((p) => [9609, 9606, 9513, 9103].includes(p.id)))
        const reload = call('MultiCampaignPlayerLoadFinish')
        assert.equal(decode(reload.find((p) => p.id === 9513)).reward_claimed_num, 1)
        assert.equal(decode(reload.find((p) => p.id === 9002)).boxes[0].finish_time, 0)
        assert.deepEqual(
            decode(repeated.find((p) => p.id === protocol.byName.get('CSProtoStaminaBoxGet').id)).reward.rewards,
            [],
        )
        assert.equal(balance(411), fee - 2n)
        assert.deepEqual(state().ornaments, afterPaid.ornaments)
        assert.equal(crisisClearCount(state()), 1, 'paid shares and replay are not additional victories')
        const instance = run().instance_id,
            savedStars = balance(413)
        call('MultiCampaignRestart', {})
        assert(run().instance_id > instance)
        assert.equal(run().materialStory, undefined)
        assert(!run().battle_complete)
        assert.equal(balance(413), savedStars)
        // A second victory of this same entry is necessary to distinguish the
        // selected first-per-condition policy from a per-clear reward. It also
        // supplies the one unclaimed box needed for the real9979 give-up path.
        call('MultiCampaignPlayerLoadFinish')
        interact(plan.stages[0].row.id)
        hurt(plan.stages[1].row.id)
        interact(plan.stages[2].row.id)
        hurt(plan.stages[3].row.id)
        interact(plan.story.marker_id)
        call('PlayerStoryStop', { story_id: plan.story.story_id, op: 1 })
        nowMs += 400000
        store.transact(session.id, Math.floor(nowMs / 1000), () => {}, { defer: true, fork: (base) => ({ ...base }) })
        const beforeJourney = state(),
            beforeJourneySql = sql(),
            journeyPending = store.pending.get(session.id),
            borrowedJourney = structuredClone(journeyPending.state)
        protocol.encode = function (type, data) {
            if (type === protocol.byId.get(11880).rsp) throw Error('crisis-journey-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => hurt(plan.story.boss_id), /crisis-journey-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), beforeJourney)
        assert.deepEqual(sql(), beforeJourneySql)
        assert.strictEqual(store.pending.get(session.id), journeyPending)
        assert.deepEqual(
            journeyPending.state,
            borrowedJourney,
            'failed11880 does not write through a borrowed journey or victory receipt',
        )
        const slower = hurt(plan.story.boss_id)
        assert(!slower.some((p) => p.id === 9004 || p.id === 9001))
        assert.deepEqual(decode(slower.find((p) => p.id === 9512)).camp[0], firstHistory)
        assert(BigInt(decode(slower.find((p) => p.id === 9513)).clearance_time) > BigInt(firstHistory.clearance_time))
        assert(run().battle_complete)
        assert.equal(crisisClearCount(state()), 2)
        assert.equal(state().journey.targets[1320205].complete, true)
        assert.equal(state().journey.targets[5040201].value, 2)
        assert.equal(state().journey.targets[5040202].value, 2)
        const journeyPacket = slower.find((p) => p.id === 11880)
        assert(journeyPacket, 'real second victory publishes11880 in the same response')
        assert.equal(
            decode(journeyPacket).journey_target.find((r) => r.target_id === 1320205).target_progress[0].condition_val,
            2,
        )
        assert.equal(run().star_mask, 1, 'second run exceeds both time-bonus thresholds')
        assert.equal(
            decode(slower.find((p) => p.id === protocol.byName.get('CSProtoMultiCampaignInfoSync').id)).camp[0].star,
            7,
            '9512 explicitly preserves earned history despite the LOCAL score staying zero',
        )
        assert.equal(
            decode(slower.find((p) => p.id === protocol.byName.get('CSProtoCurMultiCampaignInfoSync').id)).star,
            1,
            '9513 still reports the actual slower current result',
        )
        assert.equal(balance(413), savedStars, 'previously earned stars are not awarded on another clear')
        assertClosed(call('StaminaBoxGiveUp', { box_id: chest.id }), false)
        assertClosed(call('StaminaBoxGiveUp', { box_id: chest.id }), false)
        assert(run().chest_given_up)
        const abandoned = call('MultiCampaignPlayerLoadFinish')
        assert.equal(decode(abandoned.find((p) => p.id === 9513)).reward_claimed_num, 0)
        assert.equal(decode(abandoned.find((p) => p.id === 9002)).boxes[0].finish_time, 0)
        assert.equal(state().worldObjects[`${run().map_id}:${chest.worldmapid}`].active, false)
        assert.equal(balance(411), fee - 2n)
        assert.equal(balance(413), savedStars)
        assert.equal(crisisClearCount(state()), 2)
        assert.throws(
            () => call('StaminaBoxGet', { box_id: chest.id, times: 1 }),
            (e) => e.code === ErrorCode.StaminaBoxNotExist,
        )
        call('MultiCampaignQuit', {})
        assert.equal(run(), undefined)
        assert.equal(state().world.map_id, origin.map_id)
        assert.deepEqual(state().world.pos, origin.pos)
        store.close()
        store = new Store(file)
        game = new Game(protocol, store, tables, { clock: () => Math.floor(nowMs / 1000), rng: () => 0 })
        session = {}
        call('EnterGame', { open_id: name })
        assert.equal(balance(411), fee - 2n)
        assert.equal(balance(413), savedStars)
        assert(crisisRevision(state()) > 0)
        assert.equal(crisisClearCount(state()), 2)
        assert.equal(state().journey.targets[1320205].complete, true)
    } finally {
        store.close()
        if (previousRewardLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousRewardLog
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
