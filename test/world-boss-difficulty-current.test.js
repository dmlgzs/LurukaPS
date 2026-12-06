import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { worldBossKillRule, worldBossKillValue } from '../src/world-boss-kill-progress.js'
import { achievementCatalogue, observeAchievements } from '../src/achievements.js'
import { worldBossQuotaDay } from '../src/world-boss-daily.js'
import { createHash } from 'node:crypto'

test('current difficulty V death credits III and V once using death facts, with atomic sync and terminal preservation', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    let session = {},
        sequence = 1,
        millis = 1800000000000
    const game = new Game(protocol, store, tables, {
        clock: () => Math.floor(millis / 1000),
        arenaClockMs: () => millis,
    })
    const call = (name, data = {}) => {
        const entry = protocol.byName.get(name) ?? protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: sequence++,
            payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(session.id).state,
        disk = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id),
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload),
        tokens = (difficulty) => [15049, 0, difficulty, 100, 1, 400069, 1]
    try {
        const model = achievementCatalogue(tables),
            thresholds = model.rows.filter(
                (r) => model.rules.get(r.id).tokens?.[0] === 15049 && model.rules.get(r.id).tokens[2] > 0,
            )
        assert.equal(thresholds.length, 18)
        assert(thresholds.every((r) => model.rules.get(r.id).supported))
        assert.equal(worldBossKillRule(tables, tokens(99)), false)
        assert.equal(worldBossKillRule(tables, [15049, 0, 3, 0, 1, 400069, 1]), false)
        call('EnterGame', { open_id: 'world-boss-difficulty-current' })
        store.transact(session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            fundCurrentCombatActors(tables, s)
            // A minimal qualified save checkpoint, not replay of the unlock task.
            const row = tables.get('world_difficulty_city').find((r) => r.mapid === 100 && r.difficultLv === 5)
            assert.equal(row.condition, '2007#400204')
            s.taskRecords.push({ task_id: 400204, count: 1, time: 1 })
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        call('WorldDifficultySwitch', { map_id: 100, difficulty: 5 })
        assert.equal(state().worldDifficulties[100].difficulty, 5)
        assert.equal(worldBossKillValue(tables, state(), tokens(3)), 0)
        const manager = state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            row = tables.find('worldmap_100', 200585),
            guid = ((3n << 56n) | BigInt(row.id)).toString(),
            pos = row.position.split('|').map((n) => Math.round(Number(n) * 100))
        assert(!row.appearCond && !row.disappearCond)
        call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: hero, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
            },
        })
        call('TryCreateWorldObj', { objs: [guid] })
        const definition = enemyDefinition(tables, state(), guid)
        assert.equal(definition.config_id, 400069)
        assert.equal(tables.find('enemy_pack', definition.pack_id).RefreshLimitType, 1)
        // Current bosses have independent HP bars. Isolate the final-bar
        // checkpoint so this hit tests a real death, not an earlier transition.
        store.transact(session.id, 0, (s) => {
            const finalHp = definition.hp_phases?.at(-1) ?? definition.max_hp
            assert(finalHp > 0 && finalHp <= definition.max_hp)
            const live = s.combat.entities[guid] ?? {
                ...definition,
                uuid: guid,
                hp: definition.max_hp,
                sp: 0,
                alive_state: 0,
            }
            assert(live.hp > 0)
            s.combat.entities[guid] = { ...live, hp: finalHp }
        })
        assert.equal(state().worldBossDeathFacts, undefined, 'appearance and old counters are not new death facts')
        // An imported diagnostic row is not permission to reconstruct any
        // achievement or quota. Keep it intact when appending the real death.
        const historicalFact = {
            sequence: 1,
            map_id: 100,
            object_id: 200507,
            enemy_id: 400062,
            enemy_pack_id: 400062,
            actor_guid: ((3n << 56n) | 200507n).toString(),
            time: 1799990000,
            runtime_epoch: 1,
        }
        store.transact(session.id, 0, (s) => {
            s.worldBossDeathFacts = { version: 1, revision: 1, entries: [historicalFact] }
        })
        const quotaQuery = () => {
            const frames = call('SCProtoDynamicObjInfosReq', { u32: 100 }),
                packet = frames.find((p) => p.id === 9200)
            assert(packet)
            return decode(packet).extra.boss_refresh_infos.find((row) => row.boss_id === 400069)
        }
        assert.equal(quotaQuery().refresh_count, 0, 'historical diagnostics never backfill daily quota')
        assert.equal(state().worldBossDaily, undefined)
        // Four trusted current-day defeats are a quota checkpoint, not four
        // replayed fights and not a conversion of the old diagnostic row.
        store.transact(session.id, 0, (s) => {
            s.worldBossDaily = {
                version: 1,
                revision: 4,
                pending_maps: [],
                records: {
                    '100:400069': {
                        day: worldBossQuotaDay(tables, Math.floor(millis / 1000)),
                        count: 4,
                        last_time: Math.floor(millis / 1000) - 1,
                        receipts: Array.from({ length: 4 }, (_, i) =>
                            createHash('sha256')
                                .update('trusted-daily-defeat-' + i)
                                .digest('hex'),
                        ),
                    },
                },
            }
        })
        assert.equal(quotaQuery().refresh_count, 4)
        assert.equal(
            worldBossKillValue(tables, state(), tokens(0)),
            0,
            'diagnostic history is not replayed as kill credit',
        )
        const hit = () => {
            millis += 2
            return call('BattleInfoReduce', {
                base_time: String(millis),
                uint64_dic: [hero, guid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -definition.max_hp } }],
            })
        }
        const before = structuredClone(state()),
            beforeDisk = disk(),
            publisher = game.packet
        try {
            game.packet = function (name, data, ...args) {
                if (name === 'CSProtoAchievementSync' && data.achievements?.some((row) => row.id === 5010004))
                    throw Error('difficulty-achievement-encode')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(hit, /difficulty-achievement-encode/)
        } finally {
            game.packet = publisher
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeDisk)
        try {
            game.packet = function (name, data, ...args) {
                if (
                    name === 'CSProtoWorldMapSync' &&
                    data.boss_refresh_infos?.some((r) => r.boss_id === 400069 && r.refresh_count === 5)
                )
                    throw Error('boss-daily-count-codec')
                return publisher.call(this, name, data, ...args)
            }
            assert.throws(hit, /boss-daily-count-codec/)
        } finally {
            game.packet = publisher
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const packets = hit(),
            achievement = packets.find((p) => p.id === 9900 && decode(p).achievements.some((row) => row.id === 5010004))
        assert(achievement)
        const hurt = packets.findIndex((p) => p.id === 10706),
            life = packets.findIndex((p) => p.id === 10009)
        assert(hurt >= 0 && life >= 0 && packets.indexOf(achievement) > hurt && packets.indexOf(achievement) > life)
        const entries = decode(achievement).achievements
        for (const id of [5010004, 5010005, 5010006]) {
            const entry = entries.find((r) => r.id === id)
            assert.deepEqual(entry.count, [1])
            assert(BigInt(entry.finish_time) > 0n)
        }
        assert.deepEqual(state().worldBossKillProgress.counts, { '100:5:1:400069': '1' })
        const deathFacts = structuredClone(state().worldBossDeathFacts),
            deathFact = deathFacts.entries.at(-1)
        assert.equal(deathFacts.entries.length, 2)
        assert.equal(deathFacts.revision, 2)
        assert.deepEqual(deathFacts.entries[0], historicalFact)
        assert.equal(deathFact.actor_guid, guid)
        assert.equal(deathFact.enemy_id, 400069)
        assert.equal(deathFact.enemy_pack_id, definition.pack_id)
        assert.equal(deathFact.object_id, row.id)
        assert.equal(deathFact.map_id, 100)
        assert.equal(deathFact.time, Math.floor(millis / 1000))
        assert.equal(deathFact.runtime_epoch, state().combat.runtimeEpoch)
        assert.equal(deathFact.attacker_guid, hero)
        assert.equal(deathFact.player_source, true)
        assert.deepEqual(JSON.parse(disk().state).worldBossDeathFacts, deathFacts)
        const daily = structuredClone(state().worldBossDaily),
            quotaUpdate = packets
                .filter((p) => p.id === 9103)
                .map(decode)
                .flatMap((r) => r.boss_refresh_infos ?? [])
                .find((r) => r.boss_id === 400069)
        assert.equal(daily.records['100:400069'].count, 5)
        assert.equal(daily.records['100:400069'].receipts.length, 5)
        assert.deepEqual(daily.pending_maps, [])
        assert.equal(quotaUpdate.refresh_count, 5)
        assert.equal(quotaUpdate.last_refresh_time, String(Math.floor(millis / 1000)))
        assert.equal(quotaQuery().refresh_count, 5)
        call('TryDeleteWorldObj', { u64s: [guid] })
        const corpse = call('TryCreateWorldObj', { objs: [guid] }),
            corpseState = corpse
                .filter((p) => p.id === protocol.byName.get('CSProtoObjBattleInfoSync').id)
                .flatMap((p) => decode(p).infos)
                .find((row) => row.uuid === guid)
        assert(
            corpseState && corpseState.hp === 0 && corpseState.alive_state === 1,
            'quota permits the current dead-state cache, not a revived actor',
        )
        assert(
            !corpse
                .filter((p) => p.id === protocol.byName.get('SCProtoControlChangeByAddNtf').id)
                .some((p) => decode(p).agent_uid === guid),
        )
        assert.deepEqual(state().worldBossDaily, daily)
        const facts = new Map()
        for (const [difficulty, expected] of [
            [0, 1],
            [3, 1],
            [5, 1],
            [6, 0],
        ])
            assert.equal(worldBossKillValue(tables, state(), tokens(difficulty), facts), expected)
        const currentLower = structuredClone(state())
        currentLower.worldDifficulties[100].difficulty = 1
        assert.equal(
            worldBossKillValue(tables, currentLower, tokens(5)),
            1,
            'later UI difficulty never rewrites death facts',
        )
        const lowerDeath = structuredClone(state())
        lowerDeath.worldBossKillProgress.counts = { '100:3:1:400069': '1' }
        assert.equal(worldBossKillValue(tables, lowerDeath, tokens(3)), 1)
        assert.equal(worldBossKillValue(tables, lowerDeath, tokens(5)), 0)
        call('AchievementReward', { u32: 5010006 })
        const terminal = structuredClone(state().achievements.entries[5010006]),
            withoutHistory = structuredClone(state())
        assert.equal(terminal.claimed, true)
        delete withoutHistory.worldBossKillProgress
        observeAchievements(tables, withoutHistory, Math.floor(millis / 1000))
        assert.deepEqual(withoutHistory.achievements.entries[5010006], terminal)
        assert.equal(withoutHistory.worldBossKillProgress, undefined)
        const revision = disk().revision
        hit()
        assert.equal(disk().revision, revision, 'a repeated corpse report cannot repeat any difficulty credit')
        assert.deepEqual(state().worldBossDeathFacts, deathFacts, 'repeated corpse reports do not append death facts')
        assert.deepEqual(state().worldBossDaily, daily, 'a repeated corpse report never consumes quota again')
        assert.deepEqual(JSON.parse(disk().state).worldBossKillProgress, state().worldBossKillProgress)
        session = {}
        call('EnterGame', { open_id: 'world-boss-difficulty-current' })
        assert.deepEqual(state().achievements.entries[5010006], terminal)
        assert.equal(worldBossKillValue(tables, state(), tokens(3)), 1)
        assert.equal(worldBossKillValue(tables, state(), tokens(5)), 1)
        assert.deepEqual(
            state().worldBossDeathFacts,
            deathFacts,
            'login preserves the recorded source instead of backfilling',
        )
        assert.deepEqual(state().worldBossDaily, daily)
        assert.equal(quotaQuery().refresh_count, 5)
        const nextBoundary = (worldBossQuotaDay(tables, Math.floor(millis / 1000)) + 1) * 86400 - 4 * 3600
        millis = (nextBoundary - 1) * 1000
        assert.equal(quotaQuery().refresh_count, 5)
        millis = nextBoundary * 1000
        assert.equal(quotaQuery().refresh_count, 0)
        assert.equal(quotaQuery().last_refresh_time, '0')
        assert.deepEqual(
            state().worldBossDaily,
            daily,
            'business-day quota projection never replays old defeat receipts',
        )
    } finally {
        store.close()
    }
})
