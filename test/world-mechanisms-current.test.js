import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { currentCombatSeasonNow, qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables)

function fixture(name) {
    const now = currentCombatSeasonNow(tables),
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, { clock: () => now })
    let session = {},
        seq = 1,
        tick = 0
    const call = (name, data = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(session, { id: entry.id, seq: seq++, pushSeq: 0, payload: protocol.encode(entry.req, data) })
            .map((p) => ({ id: p.id, data: protocol.decode(protocol.byId.get(p.id).rsp, p.payload) }))
    }
    call('EnterGame', { open_id: name })
    const id = session.id,
        state = () => store.load(id).state
    store.transact(id, 0, (s) => {
        qualifyCurrentCombatWorld(tables, s)
        s.world.map_id = 100
    })
    const hero = String(state().player.heros_info.heros[0].guid)
    return {
        call,
        state,
        edit: (fn) => store.transact(id, 0, fn),
        step: (object) => state().worldObjects?.['100:' + object]?.state_data?.step ?? 0,
        turn: (obj_id, floor = 2) =>
            call('WorldMapTakeElevator', { obj_id, floor })
                .filter((p) => p.id === 9103)
                .flatMap((p) => p.data.map_info.objs)
                .map((obj) => [obj.obj_id, obj.state_data.step, obj.active]),
        hp: (uuid) => state().combat?.entities?.[uuid]?.hp,
        kill(uuid) {
            const definition = enemyDefinition(tables, state(), uuid),
                hp = state().combat?.entities?.[uuid]?.hp ?? definition.max_hp
            for (const hp_change of [-1, -(hp - 1)])
                call('BattleInfoReduce', {
                    base_time: String(now * 1000 + (tick += 5)),
                    uint64_dic: [hero, uuid],
                    battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change } }],
                })
        },
        relogin() {
            session = {}
            return call('EnterGame', { open_id: name })
        },
        close: () => store.close(),
    }
}

test('each crystal releases its chain and the last one unlocks the chest', () => {
    const f = fixture('mechanism-crystals')
    try {
        assert.deepEqual(f.turn(2610104), [
            [2610104, 2, true],
            [2610107, 0x20, true],
        ])
        assert.deepEqual(f.turn(2610105).at(-1), [2610107, 0x22, true])
        // Chain 3 opens, and with all three crystals lit the lock turns On.
        assert.deepEqual(f.turn(2610106).at(-1), [2610107, 0x2222, true])
        assert.equal(f.state().worldObjects['100:2610107'].complete, false)
        assert.deepEqual(f.turn(2610106), [], 'a repeated report changes nothing')
    } finally {
        f.close()
    }
})

test('a gate opens every door it is wired to, directly or through a lock switch', () => {
    const f = fixture('mechanism-doors')
    try {
        assert.deepEqual(
            f.turn(3600023).map(([id, step]) => [id, step]),
            [3600023, 3600019, 3600020, 3600021, 3600022].map((id) => [id, 2]),
        )
        for (const crystal of [3600028, 3600029, 3600034]) f.turn(crystal)
        assert.equal(f.step(3600027) & 15, 2, 'the lock switch becomes usable')
        assert.equal(f.step(3600024), 0)
        f.turn(3600027, (f.step(3600027) & ~15) | 3)
        for (const door of [3600024, 3600025, 3600026]) assert.equal(f.step(door), 2)
        // Entering the map again must not push the used switch back.
        f.relogin()
        assert.equal(f.step(3600027) & 15, 3)
    } finally {
        f.close()
    }
})

test('a gate that was switched on before the rules were followed is repaired on entry', () => {
    const f = fixture('mechanism-repair')
    try {
        f.edit((s) => {
            s.worldObjects = {
                ...s.worldObjects,
                '100:3600014': { obj_id: 3600014, active: true, complete: false, time: 1, state_data: { step: 2 } },
            }
        })
        f.relogin()
        assert.equal(f.step(3600013), 2)
        const objects = f
            .call('EnterWorldMap', { map_id: 100, point_id: 10045 })
            .flatMap((p) => p.data?.map_info?.objs ?? [])
        assert(objects.some((obj) => obj.obj_id === 3600013 && obj.state_data.step === 2))
    } finally {
        f.close()
    }
})

test('a pollution source that was left halfway can be fought again and pays its chest', () => {
    const f = fixture('mechanism-pollution'),
        play = 10040,
        source = tables
            .get('worldmap_100')
            .find((row) => row.expandId === play && tables.find('world_spawner', row.spawnerId).objectType === 101),
        roster = () =>
            f.call('WorldObjEnemyInfo', { play_id: play, obj_id: source.id }).find((p) => p.id === 9136).data
                .monster_info.monsters
    try {
        const first = roster(),
            ids = first.map((row) => row.uuid)
        f.call('PlayableStart', { u32: play })
        assert.deepEqual(roster(), first, 'asking again during the attempt changes nothing')
        for (const uuid of ids.slice(0, 5)) f.kill(uuid)
        assert.equal(f.hp(ids[0]), 0)
        f.call('PlayableCancel', { playId: play })
        assert.deepEqual(roster(), first, 'identities stay valid for the client cache')
        // The client recreates the units, which activates the new attempt.
        f.call('TryCreateWorldObj', { objs: ids })
        f.call('PlayableStart', { u32: play })
        for (const uuid of ids) {
            assert.notEqual(f.hp(uuid), 0, 'enemies of the new attempt are alive')
            f.kill(uuid)
            assert.equal(f.hp(uuid), 0)
        }
        for (const finish_step of [4, 10]) f.call('PlayableStep', { playId: play, is_step: true, finish_step })
        const finish = f.call('PlayableFinish', { playId: play }).find((p) => p.id === 9400).data.finish
        assert(finish.some((row) => row.play_id === play))
        const reward = f
            .call('PlayableScoreReward', { play_id: play, reward_info: '2' })
            .find((p) => p.id === 9409).data
        assert(reward.rewards.rewards.length > 0)
    } finally {
        f.close()
    }
})
