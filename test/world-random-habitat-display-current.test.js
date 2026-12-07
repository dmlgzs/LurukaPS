import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { ErrorCode } from '../src/error-codes.js'
import { grantRewards } from '../src/rewards.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('current random group keeps three world displays and admits all four selected battle members without inventing a reserve wave', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 }),
        session = {},
        map = 944,
        objectId = 300030,
        source = new WorldObjectCatalog(tables).object(map, objectId),
        uid = (slot) => ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(objectId)).toString()
    let sequence = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, request) })
    }
    const state = () => store.load(session.id).state
    const saved = () => state().worldObjects?.[map + ':' + objectId]
    const decode = (packets, name) => {
        const entry = protocol.byName.get(name),
            packet = packets.find((p) => p.id === entry.id)
        assert(packet, name + ' missing')
        return protocol.decode(entry.rsp, packet.payload)
    }
    const snapshot = () => ({
        state: structuredClone(state()),
        pending: structuredClone([...store.pending]),
        cache: structuredClone(session.syncCache),
    })
    try {
        call('EnterGame', { open_id: 'current-habitat-world-displays' })
        store.transact(session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            // A legitimate saved-map/position checkpoint, not a teleport or
            // story replay and not an injected random-group declaration.
            Object.assign(s.world, { map_id: map, point_id: 0, pos: source.pos })
        })
        const entered = call('EnterWorldMap', { map_id: map })
        assert(saved()?.expand_data.random_battle_group, 'current eligible natural source must be declared')
        const group = tables.find('world_enemy_group', saved().expand_data.random_battle_group.record_group_id)
        assert.equal(group.id, 1006)
        assert.equal(group.displayCount, 3)
        assert.equal(group.enemyList.split('|').length, 4)
        assert.equal(group.maxInstanceLimit, 0, 'this is not a dungeon death-refill wave')
        const wire = decode(entered, 'CSProtoWorldMapSync').map_info.objs.find((r) => r.obj_id === objectId)
        assert.deepEqual(wire.expand_data.random_battle_group.world_indexes, [0, 1, 2])
        const generation = saved().claims.random_habitat.generation
        const definitions = Array.from({ length: 4 }, (_, slot) => enemyDefinition(tables, state(), uid(slot)))
        assert(definitions.every((r) => r?.max_hp > 0 && r.group_size === 4))
        assert.equal(enemyDefinition(tables, state(), uid(4)), null)
        const probability = () =>
            decode(call('KiboCatchProbability', { cardId: 1000001, objId: uid(3) }), 'CSProtoKiboCatchProbability')
                .probability
        const unread = snapshot()
        assert.equal(probability(), 0, 'an uncreated battle-only member is not an aimable world target')
        assert.deepEqual(snapshot(), unread)
        const visible = call('TryCreateWorldObj', { objs: [uid(0), uid(1), uid(2)] })
        assert.equal(decode(visible, 'CSProtoTryCreateWorldObj').objs.length, 3)
        assert.equal(state().combat.entities[uid(3)], undefined)

        const beforeFault = snapshot(),
            encode = protocol.encode.bind(protocol),
            appear = protocol.byName.get('SCProtoObjAppearNtf').rsp
        protocol.encode = (name, value) => {
            if (name === appear && value.agent_uid === uid(3)) throw Error('battle-only-member-codec')
            return encode(name, value)
        }
        assert.throws(() => call('TryCreateWorldObj', { objs: [uid(3)] }), /battle-only-member-codec/)
        assert.deepEqual(snapshot(), beforeFault)
        protocol.encode = encode
        // Current EnterBattleCreateEnemyProcess loops the selected roster,
        // including members absent from the world display list.
        const fourth = call('TryCreateWorldObj', { objs: [uid(3)] })
        assert.equal(decode(fourth, 'CSProtoTryCreateWorldObj').objs[0].guid, uid(3))
        assert.equal(
            decode(fourth, 'CSProtoObjBattleInfoSync').infos.find((r) => r.uuid === uid(3)).hp,
            definitions[3].max_hp,
        )
        assert.equal(
            state().combat.entities[uid(3)],
            undefined,
            'appearance preserves the bounded combat mutation cache',
        )
        assert(probability() > 0)
        call('MonsterSceneChange', { infos: [{ tar_id: uid(3), scene: 1 }] })
        assert.equal(state().combat.monsterScenes[uid(3)].scene, 1)
        assert.equal(saved().claims.random_habitat.generation, generation)
        assert.deepEqual(saved().expand_data.random_battle_group.world_indexes, [0, 1, 2])
        const beforeUnknown = snapshot()
        assert.throws(
            () => call('TryCreateWorldObj', { objs: [uid(4)] }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual(snapshot(), beforeUnknown)
        store.transact(session.id, 0, (s) => grantRewards(tables, s, [{ itemtype: 3, itemid: 1000001, itemnum: 1 }]))
        const key = decode(
            call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }),
            'CSProtoCatchPetCard',
        ).catch_key
        call('TryDeleteWorldObj', { u64s: [uid(3)] })
        assert.equal(probability(), 0, 'a released actor is no longer a preview target')
        const captured = decode(
            call('CatchPet', { tar_id: uid(3), item_id: 1000001, catch_key: key }),
            'CSProtoCatchPet',
        )
        assert.equal(captured.success, true, 'release does not invalidate an issued same-incarnation catch')
        assert(state().pets.some((p) => p.guid === captured.guid))
        store.transact(session.id, 0, (s) => {
            // Accepted death checkpoint isolates re-entry preservation; no
            // fabricated kill progress, resources or replacement generation.
            s.combat.entities[uid(0)] = { uuid: uid(0), ...definitions[0], hp: 0, sp: 0, alive_state: 1 }
        })
        call('EnterWorldMap', { map_id: map })
        call('TryCreateWorldObj', { objs: [uid(0)] })
        assert.equal(state().combat.entities[uid(0)].hp, 0)
        assert.equal(saved().claims.random_habitat.generation, generation)
    } finally {
        store.close()
    }
})
