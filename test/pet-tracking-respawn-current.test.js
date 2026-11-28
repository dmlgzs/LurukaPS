import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { PetTrackingCatalog } from '../src/pet-tracking.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import fs from 'node:fs'
import path from 'node:path'

test('tracking death survives template rebuilds but a real later admitted world actor is trackable and records its next death', () => {
    const f = petModelFixture('tracking-world-respawn'),
        map = 100,
        object = 4500084,
        pet = 500932,
        id = String((3n << 56n) | BigInt(object)),
        pos = new WorldObjectCatalog(f.tables).object(map, object).pos,
        catalog = new PetTrackingCatalog(f.tables)
    let now = 1800000000
    f.game.clock = () => now
    const found = (state = f.state()) =>
        catalog.targets(state, pet, now).some((r) => r.map_id === map && r.obj_id === object && r.slot === 0)
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: map, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((m) => m.type === 1),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control,
            move = () =>
                f.call('StateUpdate', { move_msg: { map_id: map, move: [{ uuid: hero, info: { pos, angle: 0 } }] } }),
            admit = () => f.call('TryCreateWorldObj', { objs: [id] }),
            hit = () =>
                f.call('BattleInfoReduce', {
                    base_time: String(now * 1000 + 10),
                    uint64_dic: [hero, id],
                    battle_info: [
                        {
                            hurt_info: {
                                from_id: '1',
                                tar_id: '2',
                                hp_change: -enemyDefinition(f.tables, f.state(), id).max_hp,
                            },
                        },
                    ],
                })
        move()
        admit()
        assert(found())
        hit()
        const first = structuredClone(f.state().petTrackingDeaths[map][id]),
            firstEpoch = f.state().combat.runtimeEpoch
        assert.equal(first.spawn_scope.runtime_epoch, firstEpoch)
        assert(!found())
        now += 601
        const rebuilt = structuredClone(f.state())
        ;(rebuilt.worldObjects ??= {})[map + ':' + object] = { time: now, next_time: now - 1 }
        rebuilt.combat.entities[id] = { ...rebuilt.combat.entities[id], hp: 100, alive_state: 0 }
        assert(!found(rebuilt), 'ordinary time/template HP changes are not a new activation')
        f.store.transact(f.session.id, 0, (s) => {
            delete s.petTrackingDeaths[map][id].spawn_scope
        })
        f.call('EnterWorldMap', { map_id: 200, point_id: 20001 })
        f.call('MapLoadFinish')
        f.call('EnterWorldMap', { map_id: map, point_id: 10045 })
        f.call('MapLoadFinish')
        move()
        const fresh = admit()
        assert(f.state().combat.runtimeEpoch > firstEpoch)
        const life = fresh
            .filter((p) => p.id === 10009)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
            .find((row) => row.uuid === id)
        assert(life.hp > 0)
        assert.equal(life.alive_state, 0)
        assert(found(), 'old legacy death receipt must not suppress the new authoritative actor')
        const modern = structuredClone(f.state())
        modern.petTrackingDeaths[map][id] = first
        assert(found(modern), 'scoped receipt also belongs only to the prior activation')
        assert(
            !found({ ...modern, world: { ...modern.world, map_id: 101 } }),
            'a remote map without current runtime proof stays conservative',
        )
        const beforeQuery = structuredClone(f.state())
        found()
        assert.deepEqual(f.state(), beforeQuery, 'read-only tracking keeps the old receipt intact')
        hit()
        const second = f.state().petTrackingDeaths[map][id]
        assert(second.time > first.time)
        assert.equal(second.spawn_scope.runtime_epoch, f.state().combat.runtimeEpoch)
        assert(!found())
        const repeated = structuredClone(second)
        hit()
        assert.deepEqual(f.state().petTrackingDeaths[map][id], repeated)
        assert.deepEqual(f.state().taskRecords, beforeQuery.taskRecords)
        if (process.env.LURUKAPS_TRACKING_REFRESH_ARTIFACTS) {
            const output = process.env.LURUKAPS_TRACKING_REFRESH_ARTIFACTS
            fs.mkdirSync(output, { recursive: true })
            fs.writeFileSync(
                path.join(output, 'FLOW.json'),
                JSON.stringify(
                    {
                        map,
                        object,
                        pet,
                        id,
                        first,
                        second,
                        firstEpoch,
                        finalEpoch: f.state().combat.runtimeEpoch,
                        freshLifeWire: life,
                        templateRebuildKeptDead: !found(rebuilt),
                        scopedReceiptAllowedFreshActor: found(modern),
                        legacyReceiptAllowedFreshActor: true,
                        nextDeathBlocked: !found(),
                        realClientVerified: false,
                    },
                    null,
                    2,
                ) + '\n',
            )
        }
    } finally {
        f.store.close()
    }
})
