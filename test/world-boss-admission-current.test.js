import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { worldBossQuotaDay, recordLimitedBossDefeat } from '../src/world-boss-daily.js'
import { ErrorCode } from '../src/error-codes.js'

test('exhausted boss quota drains a new presence without an actor and preserves same-source active retries across the business boundary', () => {
    const f = petModelFixture('world-boss-admission-current'),
        objectId = 200585,
        guid = ((3n << 56n) | BigInt(objectId)).toString(),
        create = f.protocol.byName.get('CSProtoTryCreateWorldObj'),
        appear = f.protocol.byName.get('SCProtoObjAppearNtf'),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        result = (frames) => decode(frames.find((p) => p.id === create.id)),
        noAppearance = (frames) =>
            assert(!frames.filter((p) => p.id === appear.id).some((p) => decode(p).agent_uid === guid)),
        exhausted = () =>
            f.store.transact(f.session.id, 0, (s) => {
                s.worldBossDaily = {
                    version: 1,
                    revision: 5,
                    pending_maps: [],
                    records: {
                        '100:400069': {
                            day: worldBossQuotaDay(f.tables, now),
                            count: 5,
                            last_time: now,
                            receipts: Array.from({ length: 5 }, (_, i) =>
                                createHash('sha256').update(`trusted-quota-${now}-${i}`).digest('hex'),
                            ),
                        },
                    },
                }
            })
    let now = 1800000000
    f.game.clock = () => now
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const definition = enemyDefinition(f.tables, f.state(), guid)
        assert.equal(definition.config_id, 400069)
        assert.equal(f.tables.find('enemy_pack', definition.pack_id).RefreshLimitType, 1)
        exhausted()
        f.store.transact(f.session.id, 0, (s) => {
            const row = f.tables.find('worldmap_100', objectId),
                xyz = row.position.split('|').map(Number)
            s.worldObjects ??= {}
            s.worldObjects[`100:${objectId}`] = {
                obj_id: objectId,
                active: true,
                complete: false,
                time: now - 50,
                next_time: 0,
                pos: { x: Math.round(xyz[0] * 100), y: Math.round(xyz[1] * 100), z: Math.round(xyz[2] * 100) },
                state_data: { step: 0, complete: false, children: [] },
                claims: { audit: 'private-not-a-reward' },
            }
        })
        const before = f.state(),
            quota = structuredClone(before.worldBossDaily),
            current = structuredClone(before.combat?.enemyActivations?.[guid])
        assert(!before.combat?.entities?.[guid])
        const blocked = f.call('TryCreateWorldObj', { objs: [guid] })
        assert.deepEqual(result(blocked).objs, [])
        noAppearance(blocked)
        assert(!f.state().combat.entities[guid])
        assert.deepEqual(f.state().combat.enemyActivations?.[guid], current)
        assert(!f.state().worldObjectAoi?.agents?.[guid])
        assert.deepEqual(f.state().worldBossDaily, quota)
        const counter = blocked
            .filter((p) => p.id === 9103)
            .flatMap((p) => decode(p).boss_refresh_infos ?? [])
            .find((r) => r.boss_id === 400069)
        assert.equal(counter.refresh_count, 5)
        const hold = blocked
            .filter((p) => p.id === 9103)
            .flatMap((p) => decode(p).map_info?.objs ?? [])
            .find((r) => r.obj_id === objectId)
        assert(hold && hold.active === false)
        assert.equal(hold.time, now)
        assert.equal(hold.next_time, (worldBossQuotaDay(f.tables, now) + 1) * 86400 - 4 * 3600)
        assert(hold.next_time + 10 > hold.time, 'native inactive refresh queue has a future quota boundary')
        assert.deepEqual(hold.state_data, before.worldObjects[`100:${objectId}`].state_data)
        assert(!Object.hasOwn(hold, 'claims'))
        assert.deepEqual(
            f.state().worldObjects[`100:${objectId}`],
            before.worldObjects[`100:${objectId}`],
            'hold is only a client projection',
        )
        const unmarked = structuredClone(f.state())
        delete unmarked.worldBossDaily
        assert.equal(
            recordLimitedBossDefeat(f.tables, unmarked, {
                map_id: 100,
                object_id: 1,
                enemy_id: 400069,
                enemy_pack_id: definition.pack_id,
                actor_guid: ((3n << 56n) | 1n).toString(),
                runtime_epoch: 1,
                time: now,
            }),
            false,
            'a matching enemy number alone is not the current marked boss source',
        )
        assert.equal(unmarked.worldBossDaily, undefined)
        // Quota does not turn an invalid roster slot into an empty success.
        const badSlot = ((3n << 56n) | (255n << 32n) | BigInt(objectId)).toString()
        assert.throws(() => f.call('TryCreateWorldObj', { objs: [guid, badSlot] }), { code: ErrorCode.InvalidTarget })
        assert.deepEqual(f.state().worldBossDaily, quota)
        now = (worldBossQuotaDay(f.tables, now) + 1) * 86400 - 4 * 3600
        const admitted = f.call('TryCreateWorldObj', { objs: [guid] })
        assert.equal(result(admitted).objs[0].guid, guid)
        assert.equal(result(admitted).objs[0].is_new, true)
        assert(
            !admitted
                .filter((p) => p.id === 9103)
                .flatMap((p) => decode(p).map_info?.objs ?? [])
                .some((r) => r.obj_id === objectId && r.active === false),
        )
        const appearance = decode(admitted.find((p) => p.id === appear.id))
        assert.equal(appearance.agent_uid, guid)
        assert.equal(appearance.obj.obj_data[0].cli_battle_data.fobj_base_data.hp, definition.max_hp)
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control
        f.call('BattleInfoReduce', {
            base_time: String(now * 1000),
            uint64_dic: [hero, guid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -7 } }],
        })
        assert.equal(f.state().combat.entities[guid].hp, definition.max_hp - 7)
        const generation = f.state().combat.enemyActivations[guid].generation
        exhausted()
        const retry = f.call('TryCreateWorldObj', { objs: [guid] })
        assert.equal(result(retry).objs[0].is_new, false, 'same-source active retry is not a new challenge')
        assert(
            !retry
                .filter((p) => p.id === 9103)
                .flatMap((p) => decode(p).map_info?.objs ?? [])
                .some((r) => r.obj_id === objectId && r.active === false),
            'retry does not hide its active source',
        )
        assert.equal(f.state().combat.entities[guid].hp, definition.max_hp - 7)
        assert.equal(f.state().combat.enemyActivations[guid].generation, generation)
        f.call('TryDeleteWorldObj', { u64s: [guid] })
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.entities[guid].hp = -1
        })
        assert.throws(
            () => f.call('TryCreateWorldObj', { objs: [guid] }),
            { code: ErrorCode.GameConfig },
            'quota cannot hide damaged accepted HP',
        )
        assert.equal(f.state().combat.entities[guid].hp, -1)
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.entities[guid].hp = definition.max_hp - 7
        })
        const released = f.state(),
            readmit = f.call('TryCreateWorldObj', { objs: [guid] })
        assert.deepEqual(result(readmit).objs, [])
        noAppearance(readmit)
        assert.deepEqual(f.state().combat.entities[guid], released.combat.entities[guid])
        assert.equal(f.state().combat.enemyActivations[guid].generation, generation)
        assert.equal(f.state().worldBossDeathFacts, undefined, 'presence denial never invents death')
        assert.equal(f.state().worldObjectAoi.agents[guid].active, false)
    } finally {
        f.store.close()
    }
})
