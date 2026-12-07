import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('declared current random habitat monsters accept scene telemetry without granting actors, and reject unknown slots or unselected pools atomically', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    const game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        objectId = 4500033,
        groupId = 5151,
        uid = (slot) => ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(objectId)).toString(),
        source = new WorldObjectCatalog(tables).object(100, objectId),
        group = tables.find('world_enemy_group', groupId)
    let seq = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    const state = () => store.load(session.id).state
    const snapshot = () => ({
        state: structuredClone(state()),
        sql: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        pending: structuredClone([...store.pending]),
    })
    const report = (id, scene) =>
        call('MonsterSceneChange', { infos: [{ tar_id: id, ...(scene === undefined ? {} : { scene }) }] })
    try {
        assert.equal(source.spawner.objectType, 51)
        assert.equal(tables.find('world_enemy_group_random', source.row.expandId).enemyGroupRandom, '0#5151,100')
        call('EnterGame', { open_id: 'random-habitat-monster-scene-current' })
        store.transact(session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.world.pos = source.pos
            // A declared current source checkpoint, not a claim that the
            // still-missing natural habitat producer generated this snapshot.
            const monsters = group.enemyList.split('|').map((pack, slot) => ({
                uid: uid(slot),
                enemy_pack: Number(pack),
                obj_key: { obj_id: objectId, obj_index: slot, group_id: groupId },
            }))
            s.worldObjects = {
                ...s.worldObjects,
                ['100:' + objectId]: {
                    obj_id: objectId,
                    pos: source.pos,
                    active: true,
                    complete: false,
                    time: 1800000000,
                    expand_data: {
                        random_battle_group: {
                            record_group_id: groupId,
                            random_groups: [{ type: 0, group_id: groupId }],
                            world_indexes: monsters.map((_, i) => i),
                            monsters,
                        },
                    },
                },
            }
            for (const monster of monsters) {
                const definition = enemyDefinition(tables, s, monster.uid)
                assert(definition && definition.max_hp > 0)
                Object.assign(monster, { id: definition.config_id, level: definition.level, hp: definition.max_hp })
            }
        })
        const before = snapshot()
        const packets = report(uid(0), 1)
        assert.equal(
            packets.some((p) => p.id === protocol.byName.get('CSProtoMonsterSceneChange').id),
            false,
            'current telemetry has no request ACK',
        )
        assert.equal(state().combat.monsterScenes[uid(0)].scene, 1)
        assert.deepEqual(state().combat.entities, before.state.combat?.entities ?? {})
        assert.deepEqual(state().pets, before.state.pets)
        assert.deepEqual(state().player.sbag_infos, before.state.player.sbag_infos)
        assert.deepEqual(state().worldObjects, before.state.worldObjects)
        const accepted = snapshot()
        assert.throws(
            () => report(uid(group.enemyList.split('|').length), 1),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(snapshot(), accepted, 'an undeclared slot is not granted by a random probability pool')
        assert.throws(
            () =>
                call('MonsterSceneChange', {
                    infos: [
                        { tar_id: uid(0), scene: 2 },
                        { tar_id: uid(group.enemyList.split('|').length), scene: 1 },
                    ],
                }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(snapshot(), accepted, 'a mixed invalid batch cannot apply its earlier valid entry')
        report(uid(0), 2)
        assert.equal(state().combat.monsterScenes[uid(0)].scene, 2)
        const buffered = snapshot()
        store.db.exec(
            "CREATE TEMP TRIGGER fail_random_scene BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT, 'random-scene-sql'); END",
        )
        try {
            // This existing telemetry path intentionally defers persistence.
            // A failed flush must retain the accepted buffer for a later retry.
            assert.throws(() => store.flushPending(), /random-scene-sql/)
            assert.deepEqual(snapshot(), buffered, 'failed persistence preserves accepted metadata, SQL and pending')
        } finally {
            store.db.exec('DROP TRIGGER fail_random_scene')
        }
        store.flushPending()
        const stored = JSON.parse(
            store.db.prepare('SELECT state FROM players WHERE account_id=?').get(session.id).state,
        )
        assert.equal(stored.combat.monsterScenes[uid(0)].scene, 2)
        const none = protocol.decode(
            protocol.byName.get('CSProtoMonsterSceneChange').req,
            protocol.encode(protocol.byName.get('CSProtoMonsterSceneChange').req, { infos: [{ tar_id: uid(0) }] }),
        )
        assert.equal(Object.hasOwn(none.infos[0], 'scene'), false)
        report(uid(0))
        assert.equal(state().combat.monsterScenes[uid(0)].scene, 0)
        store.transact(session.id, 0, (s) => {
            delete s.worldObjects['100:' + objectId].expand_data.random_battle_group
        })
        const unselected = snapshot()
        assert.throws(
            () => report(uid(0), 1),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(snapshot(), unselected, 'the template pool alone remains insufficient')
    } finally {
        store.close()
    }
})
