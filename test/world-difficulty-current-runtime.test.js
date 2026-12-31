import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { selectedWorldDifficulty, worldDifficultyCatalogue } from '../src/world-difficulty-catalogue.js'

test('current map difficulty updates admitted native enemies and defaults undeclared scenes without importing legacy selections', () => {
    const f = petModelFixture('world-difficulty-current-runtime'),
        map = 100,
        object = 200940,
        id = ((3n << 56n) | BigInt(object)).toString(),
        world = new WorldObjectCatalog(f.tables),
        p = f.protocol,
        decode = (frames, name) => {
            const entry = p.byName.get(name),
                frame = frames.find((r) => r.id === entry.id)
            assert(frame, name + ' missing')
            return p.decode(entry.rsp, frame.payload)
        },
        snapshot = () => ({
            state: structuredClone(f.state()),
            sql: f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
            pending: structuredClone([...f.store.pending]),
            cache: structuredClone(f.session.syncCache),
        })
    const encode = p.encode.bind(p)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            // Explicit post-tutorial/unlock save qualification, not combat facts.
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
            s.taskRecords.push({ task_id: 400201, count: 1, time: 1 })
        })
        f.call('EnterWorldMap', { map_id: map, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((r) => r.type === 1),
            hero = manager.groups.find((r) => r.id === manager.cur_group).control
        f.call('StateUpdate', {
            move_msg: { map_id: map, move: [{ uuid: hero, info: { pos: world.object(map, object).pos, angle: 0 } }] },
        })
        const appearance = f.call('TryCreateWorldObj', { objs: [id] }),
            original = enemyDefinition(f.tables, f.state(), id)
        assert.equal(
            decode(appearance, 'CSProtoObjBattleInfoSync').infos.find((r) => r.uuid === id).hp,
            original.max_hp,
        )
        assert.equal(f.state().combat.entities[id], undefined, 'appearance does not create a mutation-cache row')
        const up = f.call('WorldDifficultySwitch', { map_id: map, difficulty: 2 }),
            upgraded = enemyDefinition(f.tables, f.state(), id)
        assert(upgraded.level > original.level)
        assert(upgraded.max_hp > original.max_hp)
        assert.equal(f.state().combat.entities[id], undefined)
        assert.deepEqual(
            decode(up, 'SCProtoWorldDifficultyInfo').infos.map((r) => [r.map_id, r.difficulty]),
            [[map, 2]],
        )
        assert(!up.some((r) => r.id === p.byName.get('CSProtoObjBattleInfoSync').id))
        // Native06008762 refreshes uncached HP/level itself; no whole wave is respawned.
        assert(!up.some((r) => r.id === p.byName.get('SCProtoObjAppearNtf').id))
        f.call('BattleInfoReduce', {
            base_time: '1800000000000',
            uint64_dic: [hero, id],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -100,
                        dmg_inc_id: 1,
                        verify_info: { op_time: '0' },
                    },
                },
            ],
        })
        const damaged = structuredClone(f.state().combat.entities[id])
        assert.equal(damaged.level, upgraded.level)
        assert.equal(damaged.max_hp, upgraded.max_hp)
        assert.equal(damaged.hp, upgraded.max_hp - 100)
        const before = snapshot(),
            syncType = p.byName.get('SCProtoWorldDifficultyInfo').rsp
        p.encode = (type, value) => {
            if (type === syncType) throw Error('difficulty-current-codec')
            return encode(type, value)
        }
        assert.throws(() => f.call('WorldDifficultySwitch', { map_id: map, difficulty: 1 }), /difficulty-current-codec/)
        assert.deepEqual(snapshot(), before)
        p.encode = encode
        let reads = 0
        const get = f.tables.get
        f.tables.get = function (name) {
            if (name === 'world_difficulty_obj_level') reads++
            return get.call(this, name)
        }
        let down
        try {
            down = f.call('WorldDifficultySwitch', { map_id: map, difficulty: 1 })
        } finally {
            f.tables.get = get
        }
        assert.equal(reads, 2, 'one old and one new definition; sending 10009 reuses the computed result')
        const settled = f.state().combat.entities[id],
            expectedHp = Number(
                (BigInt(damaged.hp) * BigInt(original.max_hp) + BigInt(damaged.max_hp) - 1n) / BigInt(damaged.max_hp),
            ),
            info = decode(down, 'CSProtoObjBattleInfoSync').infos.find((r) => r.uuid === id),
            positions = ['SCProtoWorldDifficultyInfo', 'CSProtoObjBattleInfoSync', 'CSProtoWorldDifficultySwitch'].map(
                (name) => down.findIndex((r) => r.id === p.byName.get(name).id),
            )
        assert.equal(settled.level, original.level)
        assert.equal(settled.max_hp, original.max_hp)
        assert.equal(settled.hp, expectedHp)
        assert.equal(info.hp, expectedHp)
        assert(positions[0] >= 0 && positions[0] < positions[1] && positions[1] < positions[2])

        // Current worldMapLvState/configTpl choose1 for a scene with no city row.
        // Old saved difficulty is source data, not authority for an undeclared map.
        const legacy = structuredClone(f.state())
        assert(f.tables.find('world_city', 102))
        assert(!worldDifficultyCatalogue(f.tables).maps.has(102))
        legacy.world.map_id = 102
        legacy.world.difficulty = 3
        const unchanged = structuredClone(legacy)
        assert.equal(selectedWorldDifficulty(f.tables, legacy), 1)
        assert.equal(selectedWorldDifficulty(f.tables, legacy, 102), 1)
        assert.deepEqual(legacy, unchanged, 'lookup does not rewrite historical save fields')
        delete legacy.worldDifficulties
        legacy.world.map_id = map
        legacy.world.difficulty = 2
        assert.equal(selectedWorldDifficulty(f.tables, legacy), 2, 'valid configured-map legacy import is retained')
    } finally {
        p.encode = encode
        f.store.close()
    }
})

test('11403 applies one per-map selection snapshot, clamps to minima and unlocks, and preserves active enemies', () => {
    const f = petModelFixture('current-difficulty-all')
    const apply = (u32) => f.call('WorldDifficultySwitchAll', { u32 })
    const levels = () => [100, 101].map((map) => f.state().worldDifficulties[map].difficulty)
    const id = ((3n << 56n) | 200940n).toString()
    try {
        f.store.transact(f.session.id, 0, (state) => {
            qualifyCurrentCombatWorld(f.tables, state)
            fundCurrentCombatActors(f.tables, state)
            for (const task_id of [400201, 400202]) state.taskRecords.push({ task_id, count: 1, time: 1 })
            state.worldDifficulties[101].redpoints = [2]
            const def = enemyDefinition(f.tables, state, id)
            state.combat = {
                map_id: 100,
                entities: { [id]: { ...def, uuid: id, hp: Math.floor(def.max_hp / 2), alive_state: 0 } },
                hatred: { players: {}, objects: {} },
            }
        })
        assert.deepEqual(levels(), [1, 2])
        assert.throws(() => apply(99), { code: ErrorCode.WorldDifficultyLevelNotExist })
        const old = f.state().combat.entities[id]
        const up = apply(7)
        assert.deepEqual(levels(), [3, 3])
        const difficulty = up.filter((p) => p.id === 11400)
        assert.equal(difficulty.length, 1)
        const sync = f.protocol.decode('SCWorldDifficultyInfoSync', difficulty[0].payload)
        assert.equal(sync.send_type, 1)
        assert.deepEqual(
            sync.infos.map((x) => [x.map_id, x.difficulty]),
            [
                [100, 3],
                [101, 3],
            ],
        )
        assert.deepEqual(sync.infos[1].redpoints_info, [{ difficulty: 2, redpoint: true }])
        const hp = up.findIndex((p) => p.id === 10009)
        assert(up.indexOf(difficulty[0]) < hp && hp < up.findIndex((p) => p.id === 11403))
        const now = f.state().combat.entities[id]
        assert.notEqual(old.max_hp, now.max_hp)
        assert.equal(now.hp, Math.ceil((old.hp * now.max_hp) / old.max_hp))
        const beforeRepeat = structuredClone(f.state().worldDifficulties)
        // System unlocks may publish 6580 independently of map selection.
        assert.deepEqual(
            apply(3)
                .filter((p) => p.id !== 6580)
                .map((p) => p.id),
            [11403],
        )
        assert.deepEqual(f.state().worldDifficulties, beforeRepeat)
        assert.deepEqual(f.state().combat.entities[id], now)
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.hatred.players[f.session.id] = { id: f.session.id, target_obj_ids: [id] }
        })
        assert.throws(() => apply(1), { code: ErrorCode.PlayerInFight })
        assert.deepEqual(levels(), [3, 3])
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.hatred.players = {}
        })
        apply(1)
        assert.deepEqual(levels(), [1, 2])
    } finally {
        f.store.close()
    }
})
