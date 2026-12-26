import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { worldBossQuotaDay, worldBossDailySnapshot } from '../src/world-boss-daily.js'
import { timedSpawnerRebirth } from '../src/world-rebirth-rule.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'
import { recordWorldBossRespawn } from '../src/world-boss-respawn-state.js'
import { refreshWorldBossRespawns } from '../src/world-boss-respawn.js'

test('a real marked boss death uses its current spawner cooldown, births one new generation and retains quota and global hurt history atomically', () => {
    const f = petModelFixture('world-boss-respawn-current'),
        map = 100,
        objectId = 200585,
        guid = ((3n << 56n) | BigInt(objectId)).toString(),
        key = `${map}:${objectId}`,
        seconds = Number(
            f.tables
                .find('world_spawner', f.tables.find('worldmap_100', objectId).spawnerId)
                .spawnerReborn.split('|')[1],
        ),
        boundary = (worldBossQuotaDay(f.tables, 1800000000) + 1) * 86400 - 4 * 3600,
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        sql = () => savedRow(f.store, f.session.id),
        entry = () => f.state().worldBossRespawns?.entries[key],
        packet = f.game.packet
    const rawCall = f.call
    let now = boundary - 2 * seconds - 5,
        currentSession = f.session
    f.call = (name, data = {}) => rawCall(name, data, currentSession)
    f.game.clock = () => now
    try {
        assert.equal(seconds, 60)
        assert.equal(Number(f.tables.get('game').find((r) => r.title === 'BOSS_ELITE_INTO_CD').value) * 60, 3600)
        assert.equal(timedSpawnerRebirth(f.tables, 99013).seconds, seconds)
        assert.equal(timedSpawnerRebirth(f.tables, 99012).seconds, 600, 'each source uses its own parameter')
        assert.equal(timedSpawnerRebirth(f.tables, 99017), null, 'an empty refresh rule does not inherit a timer')
        assert.throws(
            () => timedSpawnerRebirth({ find: () => ({ spawnerReborn: '6|0' }) }, 99013),
            (error) => error.code === ErrorCode.GameConfig,
        )
        f.store.transact(f.session.id, now, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
        })
        f.call('EnterWorldMap', { map_id: map, point_id: 10045 })
        f.call('MapLoadFinish')
        assert.equal(f.state().world.map_load_finished.map_id, map)
        assert.notEqual(f.state().world.client_loaded, true, 'ordinary9151 is not the dungeon9596 handshake')
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control,
            pos = f.tables
                .find('worldmap_100', objectId)
                .position.split('|')
                .map((v) => Math.round(Number(v) * 100))
        f.call('StateUpdate', {
            move_msg: {
                map_id: map,
                move: [{ uuid: hero, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [guid] })
        const definition = enemyDefinition(f.tables, f.state(), guid),
            hit = (index) => ({
                base_time: String(now * 1000),
                uint64_dic: [hero, guid],
                // Current HP phases clamp each hit at its phase boundary.
                // Supply one distinct accepted hit per phase; this does not
                // bypass phase protection or replay a complete boss story.
                battle_info: Array.from({ length: definition.hp_phases?.length ?? 1 }, (_, phase) => ({
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -definition.max_hp,
                        dmg_inc_id: (index - 1) * (definition.hp_phases?.length ?? 1) + phase + 1,
                        verify_info: { op_time: '0' },
                    },
                })),
            }),
            firstHit = hit(1),
            firstGeneration = f.state().combat.enemyActivations[guid].generation
        assert.equal(f.state().worldBossRespawns, undefined, 'appearance never backfills a timer')
        const death = f.call('BattleInfoReduce', firstHit)
        assert(
            entry(),
            JSON.stringify({
                entity: f.state().combat.entities[guid],
                activation: f.state().combat.enemyActivations[guid],
                facts: f.state().worldBossDeathFacts,
                now,
            }),
        )
        assert.equal(entry().phase, 'cooling')
        assert.equal(entry().cooldown_due, now + seconds)
        assert.equal(entry().available_at, now + seconds)
        assert.equal(f.state().worldBossDaily.records['100:400069'].count, 1)
        const scheduled = death
            .filter((p) => p.id === 9103)
            .flatMap((p) => decode(p).map_info?.objs ?? [])
            .find((o) => o.obj_id === objectId)
        assert(scheduled && scheduled.active === false && scheduled.next_time === now + seconds)
        assert(!Object.hasOwn(scheduled, 'owned_record_hash'), 'private ownership stays outside WorldObj')
        assert(!death.some((p) => p.id === 11055), 'the quota and cooldown are same-map deltas')
        // A second table-backed cooldown in a private copy isolates the
        // publication boundary. It must not send the first timer again.
        const copy = structuredClone(f.state()),
            other = 201079,
            sent = []
        const pack = f.tables.find(
            'enemy_pack',
            Number(f.tables.find('world_enemy_group', f.tables.find('worldmap_100', other).expandId).enemyList),
        )
        assert(
            recordWorldBossRespawn(f.tables, copy, {
                map_id: map,
                object_id: other,
                enemy_pack_id: pack.id,
                enemy_id: pack.enemyId,
                actor_guid: String((3n << 56n) | BigInt(other)),
                runtime_epoch: copy.combat.runtimeEpoch,
                generation: 1,
                scope_key: 'runtime',
                time: now,
            }),
        )
        const context = {
            tables: f.tables,
            state: copy,
            id: f.session.id,
            now,
            pushWorldObjects: (message) => sent.push(message),
        }
        assert(refreshWorldBossRespawns(context))
        assert.deepEqual(
            sent.flatMap((message) => message.map_info.objs.map((obj) => obj.obj_id)),
            [other],
        )
        assert(!refreshWorldBossRespawns(context))
        assert.equal(sent.length, 1)
        const firstDue = entry().available_at
        now = firstDue - 1
        const early = f.game.tick(f.session.id, f.session)
        assert(
            !early
                .filter((p) => p.id === 9103)
                .flatMap((p) => decode(p).map_info?.default_objs ?? [])
                .includes(objectId),
        )
        assert.equal(f.state().combat.entities[guid].hp, 0)
        f.call('TryCreateWorldObj', { objs: [guid] })
        assert.equal(f.state().combat.entities[guid].hp, 0)
        assert.equal(f.state().combat.enemyActivations[guid].generation, firstGeneration)
        now = firstDue
        const born = f.game.tick(f.session.id, f.session)
        assert(
            born
                .filter((p) => p.id === 9103)
                .flatMap((p) => decode(p).map_info?.default_objs ?? [])
                .includes(objectId),
        )
        assert.equal(entry().phase, 'alive')
        assert(f.state().combat.enemyActivations[guid].generation > firstGeneration)
        assert.equal(f.state().combat.entities[guid].hp, definition.max_hp)
        const firstReceipts = structuredClone(f.state().combat.hurt_receipts)
        assert(firstReceipts.receipt.ranges.some(([a, b]) => a <= 1 && b >= 1))
        f.call('BattleInfoReduce', firstHit)
        assert.equal(
            f.state().combat.entities[guid].hp,
            definition.max_hp,
            'a stamped old-life hit cannot kill the new actor',
        )
        assert.equal(f.state().worldBossDaily.records['100:400069'].count, 1)
        f.call('TryCreateWorldObj', { objs: [guid] })
        // Three trusted current-day quota receipts isolate the last allowed
        // challenge. They are not replayed battles or diagnostic backfill.
        now = boundary - 5
        f.store.transact(f.session.id, now, (s) => {
            const q = s.worldBossDaily.records['100:400069']
            s.worldBossDaily = {
                ...s.worldBossDaily,
                records: {
                    ...s.worldBossDaily.records,
                    '100:400069': {
                        ...q,
                        count: 4,
                        receipts: [
                            ...q.receipts,
                            ...Array.from({ length: 3 }, (_, i) =>
                                createHash('sha256')
                                    .update('trusted-quota-before-final-' + i)
                                    .digest('hex'),
                            ),
                        ],
                    },
                },
            }
        })
        f.call('BattleInfoReduce', hit(2))
        assert.equal(f.state().worldBossDaily.records['100:400069'].count, 5)
        assert.equal(entry().cooldown_due, boundary - 5 + seconds)
        assert.equal(entry().available_at, boundary - 5 + seconds, 'quota reset cannot shorten an unfinished cooldown')
        const pending = structuredClone(entry()),
            reconnect = {}
        rawCall('EnterGame', { open_id: f.name }, reconnect)
        currentSession = reconnect
        f.session = reconnect
        f.call('MapLoadFinish')
        assert.deepEqual(entry(), pending, 'a warm login preserves the accepted death and deadline')
        assert.equal(f.state().worldObjects[key].active, false)
        assert.equal(f.state().combat.entities[guid]?.hp ?? 0, 0)
        const heroHp = () => f.state().player.heros_info.battle_infos.find((r) => r.hero_id === hero).hp,
            beforeHurt = heroHp()
        f.call('BattleInfoReduce', {
            base_time: String(now * 1000),
            uint64_dic: [hero],
            battle_info: [{ hurt_info: { from_id: '0', tar_id: '1', hp_change: -1, dmg_inc_id: 3 } }],
        })
        assert.equal(heroHp(), beforeHurt - 1)
        now = boundary
        f.game.tick(f.session.id, f.session)
        const quota = worldBossDailySnapshot(f.tables, f.state(), map, now).find((r) => r.boss_id === 400069)
        assert.equal(quota.refresh_count, 0)
        assert.equal(f.state().combat.entities[guid].hp, 0)
        assert.equal(entry().phase, 'cooling')
        now = entry().available_at
        f.store.transact(f.session.id, now, (s) => {
            const b = s.combat
            b.skills[guid] = { unit_id: guid, skill: { skill_id: 1 } }
            b.skills[hero] = { unit_id: hero, skill: { skill_id: 2 } }
            b.elements['90001'] = {
                uniqueId: '90001',
                tar_id: guid,
                buff: { cfg_id: 600090, executor_id: guid, attacker_id: guid },
            }
            b.elements['90002'] = {
                uniqueId: '90002',
                tar_id: hero,
                buff: { cfg_id: 600090, executor_id: hero, attacker_id: hero },
            }
            b.shields = { ...b.shields, [guid]: [{ id: 1, val: 100 }], [hero]: [{ id: 2, val: 200 }] }
            b.skillEffects = { ...b.skillEffects, ['boss-effect']: { uuid: guid }, ['hero-effect']: { uuid: hero } }
        })
        const before = f.state(),
            saved = sql(),
            globalReceipts = structuredClone(before.combat.hurt_receipts),
            deathFacts = structuredClone(before.worldBossDeathFacts),
            oldGeneration = before.combat.enemyActivations[guid].generation
        f.game.packet = function (id, value, ...args) {
            if (id === 'CSProtoWorldMapSync' && value.map_info?.default_objs?.includes(objectId))
                throw Error('boss-rebirth-codec')
            return packet.call(this, id, value, ...args)
        }
        assert.throws(() => f.game.tick(f.session.id, f.session), /boss-rebirth-codec/)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(sql(), saved)
        f.game.packet = packet
        const rebirth = f.game.tick(f.session.id, f.session),
            state = f.state()
        assert.equal(entry().phase, 'alive')
        assert(state.combat.enemyActivations[guid].generation > oldGeneration)
        assert.equal(state.combat.entities[guid].hp, definition.max_hp)
        assert.equal(state.combat.entities[guid].alive_state, 0)
        assert(globalReceipts.receipt.ranges.some(([a, b]) => a <= 3 && b >= 3))
        assert.deepEqual(state.combat.hurt_receipts, globalReceipts)
        assert.equal(heroHp(), beforeHurt - 1, 'a boss new life does not restore the hero')
        assert.deepEqual(state.worldBossDeathFacts, deathFacts, 'birth is not another kill')
        assert.equal(state.combat.skills[guid], undefined)
        assert.deepEqual(state.combat.skills[hero], before.combat.skills[hero])
        assert.equal(state.combat.elements['90001'], undefined)
        assert.deepEqual(state.combat.elements['90002'], before.combat.elements['90002'])
        assert.equal(state.combat.shields[guid], undefined)
        assert.deepEqual(state.combat.shields[hero], before.combat.shields[hero])
        assert.equal(state.combat.skillEffects['boss-effect'], undefined)
        assert.deepEqual(state.combat.skillEffects['hero-effect'], before.combat.skillEffects['hero-effect'])
        const reset = rebirth.findIndex((p) => p.id === 9103 && decode(p).map_info?.default_objs?.includes(objectId)),
            alive = rebirth.findIndex(
                (p) =>
                    p.id === f.protocol.byName.get('CSProtoObjBattleInfoSync').id &&
                    decode(p).infos.some((r) => r.uuid === guid && r.hp > 0),
            )
        assert(reset >= 0 && alive > reset, 'new alive cache follows the world-data reset')
        assert.equal(state.worldObjects[key].next_time, 0)
        const revision = state.worldBossRespawns.revision
        f.game.tick(f.session.id, f.session)
        assert.equal(f.state().worldBossRespawns.revision, revision)
        assert.equal(JSON.parse(sql().state).worldBossRespawns.entries[key].phase, 'alive')
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
